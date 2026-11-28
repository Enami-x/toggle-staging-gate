import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

const discoveryBackoffMs = [100, 250];
const transientReadCodes = new Set([
  "EAI_AGAIN", "ECONNREFUSED", "ECONNRESET", "EPIPE", "ETIMEDOUT",
  "UND_ERR_SOCKET", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT", "TimeoutError",
]);

export const digest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");

export class FlagsmithError extends Error {
  constructor(method, status, validation) {
    super(`Flagsmith ${method} request failed (HTTP ${status})`);
    this.status = status;
    Object.defineProperty(this, "validation", { value: validation });
  }
}

export class Flagsmith {
  constructor({ url, key, token, tag, fetcher = fetch }) {
    this.api = new URL("/api/v1/", url);
    this.key = key;
    this.token = token;
    this.tag = tag;
    this.fetcher = fetcher;
    this.environmentPath = `environments/${encodeURIComponent(key)}/`;
    this.identityPath = `${this.environmentPath}identities/`;
  }

  async request(path, { method = "GET", body, sdk = false } = {}) {
    const url = new URL(path, this.api);
    if (url.origin !== this.api.origin || !url.pathname.startsWith(this.api.pathname)) {
      throw new Error("Flagsmith returned a URL outside its API");
    }
    const response = await this.fetcher(url, {
      method,
      redirect: "error",
      signal: AbortSignal.timeout(8_000),
      headers: {
        accept: "application/json",
        ...(sdk ? { "X-Environment-Key": this.key } : { authorization: `Api-Key ${this.token}` }),
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!response.ok) {
      const validation = response.status === 400 ? await response.json().catch(() => undefined) : undefined;
      throw new FlagsmithError(method, response.status, validation);
    }
    return response.status === 204 ? undefined : response.json();
  }

  async #discoveryGet(path) {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.request(path);
      } catch (error) {
        if (!(error instanceof TypeError && ["fetch failed", "terminated"].includes(error.message)) &&
          !transientReadCodes.has(error.code ?? error.name)) throw error;

        const cause = error.cause ?? error;
        const causes = cause instanceof AggregateError && cause.errors.length ? cause.errors : [cause];
        const retry = attempt < discoveryBackoffMs.length &&
          causes.every(item => transientReadCodes.has(item.code ?? item.name));
        const details = causes.map(item => {
          const code = item.code ?? item.name;
          return [code, item.message].filter(Boolean).join(": ");
        }).join(", ");
        let safeDetails = details.replace(/https?:\/\/[^\s"'<>]+/gi, "[url]");
        for (const secret of [this.key, this.token].filter(Boolean)) {
          safeDetails = safeDetails.replaceAll(secret, "[redacted]").replaceAll(encodeURIComponent(secret), "[redacted]");
        }
        const diagnostic = `Flagsmith discovery GET failed (attempt ${attempt + 1}): ${safeDetails.slice(0, 300)}`;
        console.warn(diagnostic);
        if (!retry) throw new Error(diagnostic, { cause: error });
        await delay(discoveryBackoffMs[attempt]);
      }
    }
  }

  async list(path, { discovery = false } = {}) {
    const rows = [];
    const seen = new Set();
    while (path) {
      const url = new URL(path, this.api);
      if (seen.has(url.href) || seen.size >= 100) throw new Error("Invalid Flagsmith pagination");
      seen.add(url.href);
      const page = await (discovery ? this.#discoveryGet(url) : this.request(url));
      if (Array.isArray(page)) return rows.concat(page);
      if (!Array.isArray(page?.results)) throw new Error("Invalid Flagsmith list response");
      rows.push(...page.results);
      path = page.next ? new URL(page.next, url) : null;
    }
    return rows;
  }

  async environment() {
    const environment = await this.#discoveryGet(this.environmentPath);
    if (!Number.isInteger(environment.id) || !Number.isInteger(environment.project)) {
      throw new Error("Could not identify the configured Flagsmith environment and project");
    }
    return environment;
  }

  async snapshot() {
    const environment = await this.environment();
    const projectPath = `projects/${environment.project}/`;
    const discovery = { discovery: true };
    const [project, tags, features, states] = await Promise.all([
      this.#discoveryGet(projectPath),
      this.list(`${projectPath}tags/`, discovery),
      this.list(`${projectPath}features/?is_archived=false`, discovery),
      this.list(`${this.environmentPath}featurestates/`, discovery),
    ]);
    if (project.use_edge_identities || environment.hide_disabled_flags) {
      throw new Error("Use a Flagsmith environment with standard identities and disabled flags visible");
    }
    const tagIds = new Set(tags.filter(tag => tag.label === this.tag).map(tag => tag.id));
    const defaults = states.filter(row => row.identity == null && row.feature_segment == null);
    const byFeature = new Map(defaults.map(row => [row.feature, row]));
    const flags = features
      .filter(feature => !feature.is_archived && feature.type === "STANDARD" &&
        !feature.is_server_key_only && feature.tags?.some(tag => tagIds.has(tag)))
      .flatMap(feature => {
        const row = byFeature.get(feature.id);
        if (!row || typeof row.enabled !== "boolean") {
          throw new Error(`Missing environment default for tagged flag ${feature.name}`);
        }
        if (row.feature_state_value != null && row.feature_state_value !== "") return [];
        return [{ id: feature.id, name: feature.name, enabled: row.enabled }];
      })
      .sort((a, b) => a.name.localeCompare(b.name));
    if (new Set(flags.map(flag => flag.name)).size !== flags.length) throw new Error("Duplicate flag names");

    const flagIds = new Set(flags.map(flag => flag.id));
    const fingerprints = defaults.map(row => [
      row.feature, row.id, row.enabled, row.feature_state_value, row.updated_at,
      row.multivariate_feature_state_values,
    ]).sort((a, b) => a[0] - b[0]);
    const catalog = digest(flags.map(({ id, name }) => [id, name]));
    const surroundings = digest(fingerprints.filter(([id]) => !flagIds.has(id)));
    return {
      environmentId: environment.id,
      flags,
      values: Object.fromEntries(flags.map(flag => [flag.name, flag.enabled])),
      catalog,
      surroundings,
      fingerprint: digest([environment.id, catalog, fingerprints]),
    };
  }

  async createIdentity(identifier) {
    const result = await this.request(this.identityPath, { method: "POST", body: { identifier } });
    if (!Number.isInteger(result?.id) || result.identifier !== identifier) {
      throw new Error("Flagsmith did not return the new identity ID");
    }
    return result.id;
  }

  async deleteIdentity(id, identifier) {
    if (id == null) {
      // A POST can commit even when its response is lost.
      const query = new URLSearchParams({ q: `"${identifier}"` });
      const identities = await this.list(`${this.identityPath}?${query}`);
      id = identities.find(identity => identity.identifier === identifier)?.id;
      if (id == null) return;
    }
    try {
      await this.request(`${this.identityPath}${id}/`, { method: "DELETE" });
    } catch (error) {
      if (error.status !== 404) throw error;
    }
  }

  setOverride(identityId, feature, enabled) {
    return this.request(`${this.identityPath}${identityId}/featurestates/`, {
      method: "POST", body: { feature, enabled },
    });
  }

  async servedFlags(identifier) {
    const query = new URLSearchParams({ identifier });
    const data = await this.request(`identities/?${query}`, { sdk: true });
    if (!Array.isArray(data?.flags)) throw new Error("Invalid Flagsmith SDK flags response");
    return Object.fromEntries(data.flags.map(flag => [flag.feature.name, flag.enabled]));
  }
}
