import { Flagsmith } from "../src/flagsmith.mjs";
import { sampleFlagNames } from "../src/sample.mjs";

const {
  FLAGSMITH_URL: url, FLAGSMITH_ENVIRONMENT_KEY: key, FLAGSMITH_MANAGEMENT_KEY: token,
  FLAG_TAG: label = "toggle-gate", WEBHOOK_SECRET: secret,
} = process.env;
const register = process.argv.includes("--webhook");
if (!url || !key || !token || (register && !secret)) {
  throw new Error("Set the Flagsmith URL, environment key, Management API key, and webhook secret in .env");
}
const flagsmith = new Flagsmith({ url, key, token, tag: label });
const environment = await flagsmith.environment();
const project = `projects/${environment.project}/`;
const tagsPath = `${project}tags/`;
const featuresPath = `${project}features/`;
const tags = await flagsmith.list(tagsPath);
const tag = tags.find(item => item.label === label) ?? await flagsmith.request(tagsPath, {
  method: "POST", body: { label, color: "#266343" },
});
const existing = await flagsmith.list(featuresPath);
if (existing.some(flag => flag.name === "gate_fixture_9" && !flag.is_archived && flag.tags?.includes(tag.id))) {
  throw new Error(`Remove the ${label} tag from the old sample flag gate_fixture_9 before seeding sticky_footer`);
}
for (const name of sampleFlagNames) {
  const flag = existing.find(item => item.name === name);
  if (flag) {
    if (flag.is_archived || flag.type !== "STANDARD" || !flag.tags?.includes(tag.id)) {
      throw new Error(`Existing flag ${name} conflicts with the sample flags. Use a dedicated project.`);
    }
    continue;
  }
  await flagsmith.request(featuresPath, {
    method: "POST", body: { name, type: "STANDARD", default_enabled: false, tags: [tag.id] },
  });
}
console.log(`Sample flags available in ${environment.name}: ${sampleFlagNames.join(", ")}`);

if (register) {
  const url = process.env.FLAGSMITH_WEBHOOK_URL || "http://toggle-runner.test:3100/webhooks/flagsmith";
  const webhooksPath = `${flagsmith.environmentPath}webhooks/`;
  const webhooks = await flagsmith.list(webhooksPath);
  const existing = webhooks.find(item => item.url === url);
  if (!existing) {
    try {
      await flagsmith.request(webhooksPath, { method: "POST", body: { url, secret, enabled: true } });
    } catch (error) {
      const validation = ["url", "secret", "enabled", "non_field_errors", "detail"].flatMap(field =>
        [error.validation?.[field]].flat()
          .filter(message => typeof message === "string")
          .map(message => `${field}: ${message}`),
      );
      if (!validation.length) throw error;
      let message = validation.join(" ").replace(/[\r\n]+/g, " ");
      for (const credential of [key, token, secret]) message = message.replaceAll(credential, "[redacted]");
      throw new Error(`Webhook registration failed (HTTP 400). ${message.slice(0, 400)}`);
    }
  } else if (!existing.enabled || existing.secret !== secret) {
    throw new Error("A webhook for this URL already exists with different settings. Update it in Flagsmith.");
  }
  console.log(`Environment webhook registered: ${url}`);
}
