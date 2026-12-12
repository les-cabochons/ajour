import { handoffCapabilitySchema } from "./handoffs.ts";
import { z } from "zod";
import {
  agentTaskObjectSchema,
  checkAgentTaskWeekLink,
  pluginCapabilitiesObjectSchema,
  pluginFieldSchema,
  pluginFieldValuesSchema,
  pluginManifestObjectSchema,
} from "./plugins.ts";
import { projectDataShapeDefinitionSchema } from "./project-data-shapes.ts";
import { PLUGIN_API_4 } from "./plugin-api-4-version.ts";
import { readToolInputSchemas, writeToolInputSchemas } from "./agent-tools.ts";
import { apiReadToolInputSchemas } from "./api-agent-tools.ts";
import { getDomain, parse as parseHost } from "tldts";
import {
  connectionAccessOn,
  DENIED_REQUEST_HEADER_PREFIXES,
  DENIED_REQUEST_HEADERS,
  endpointPatternMatches,
  isDeniedHeaderName,
  isEndpointPattern,
} from "./plugin-request-rules.ts";
import {
  PLUGIN_MEMORY_CEILING_MB,
  pluginStartModeSchema,
  type PluginStartMode,
} from "./plugin-lifecycle.ts";

export {
  connectionAccessOn,
  DENIED_REQUEST_HEADER_PREFIXES,
  DENIED_REQUEST_HEADERS,
  endpointPatternMatches,
};

/*
 * Plugin API 4: the manifest of a plugin that runs in its own sandboxed
 * renderer and reaches the network only through Ajour's broker, which holds
 * every credential. Decided in #219 and the spec #381, after ADR 0007 and
 * ADR 0010.
 *
 * The manifest declares everything the broker enforces and the Access section
 * shows: the auth scheme, the base address, derived hosts, an endpoint
 * allowlist per host, request headers, public hosts, how the plugin starts,
 * and each agent task's MCP tools. Secret fields are host-owned: Ajour never
 * passes one to a plugin and never accepts one back.
 */

export { PLUGIN_API_4 };

export { PLUGIN_MEMORY_CEILING_MB, pluginStartModeSchema };
export type { PluginStartMode };

/**
 * A strict object, so a misspelt key fails instead of being dropped, with a
 * plain message for each key a later API reserves.
 */
function strictObject<Shape extends z.ZodRawShape>(
  shape: Shape,
  reserved: Record<string, string> = {},
) {
  return z
    .object(shape, {
      errorMap: (issue, context) => {
        if (issue.code === z.ZodIssueCode.unrecognized_keys) {
          const key = issue.keys.find((candidate) => candidate in reserved);
          if (key) return { message: reserved[key]! };
        }
        return { message: context.defaultError };
      },
    })
    .strict();
}

const fieldIdSchema = z.string().trim().min(1).max(120);

/**
 * A connection field or agent task setting. `passToPlugin` exists only so a
 * manifest that asks for a secret to reach its code fails with a clear
 * message: secret fields never reach a plugin.
 */
export const pluginApi4FieldSchema = strictObject(
  {
    ...pluginFieldSchema.shape,
    passToPlugin: z.boolean().optional(),
  },
  {
    generated:
      "Generated secret fields are reserved, and this version of Ajour doesn't support them.",
  },
).superRefine((field, context) => {
  if (field.secret && field.passToPlugin === true) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["passToPlugin"],
      message:
        "Secret fields are host-owned: Ajour never passes one to a plugin.",
    });
  }
});
export type PluginApi4Field = z.infer<typeof pluginApi4FieldSchema>;

export const pluginHttpMethods = [
  "GET",
  "HEAD",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
] as const;
export const pluginHttpMethodSchema = z.enum(pluginHttpMethods);
export type PluginHttpMethod = z.infer<typeof pluginHttpMethodSchema>;

const accessChoiceIdSchema = z.string().regex(/^[a-z][A-Za-z0-9]{0,39}$/);

export const pluginEndpointSchema = strictObject({
  method: pluginHttpMethodSchema,
  path: z
    .string()
    .max(500)
    .refine(
      isEndpointPattern,
      "An endpoint is a path relative to its host, starting with /, such as /rest/api/3/issue/*.",
    ),
  /**
   * The connection access choice that unlocks the endpoint. Without one, the
   * endpoint is open whenever its capability is on.
   */
  access: accessChoiceIdSchema.optional(),
});
export type PluginEndpoint = z.infer<typeof pluginEndpointSchema>;

const HOST_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/** The Public Suffix List, with its private section: github.io counts too. */
const PUBLIC_SUFFIXES = { allowPrivateDomains: true } as const;

/**
 * A lowercase DNS name of at least two labels, and never an IP address in
 * any form a URL parser reads as one, such as `127.0x1` or `2130706433`.
 */
function isDomainName(value: string) {
  const labels = value.split(".");
  if (
    value.length > 253 ||
    labels.length < 2 ||
    !labels.every((label) => HOST_LABEL.test(label)) ||
    /^\d+$/.test(labels.at(-1)!)
  ) {
    return false;
  }
  let hostname: string;
  try {
    hostname = new URL(`https://${value}`).hostname;
  } catch {
    return false;
  }
  return hostname === value && !parseHost(value).isIp;
}

/**
 * Names reserved for local or private use, or that never resolve on the
 * public internet. A fixed host a plugin names may not end in one.
 * Wildcard DNS such as nip.io is the broker's to refuse, from the addresses a
 * name resolves to.
 */
const RESERVED_SUFFIXES = [
  "localhost",
  "local",
  "internal",
  "test",
  "invalid",
  "example",
  "home.arpa",
  "lan",
] as const;

function hasReservedSuffix(host: string) {
  return RESERVED_SUFFIXES.some(
    (suffix) => host === suffix || host.endsWith(`.${suffix}`),
  );
}

/**
 * A host name that a plugin may name as a fixed address: not a reserved one.
 * The broker also asks it of a name it cannot resolve itself.
 */
export function isPublicDomainName(value: string) {
  return isDomainName(value) && !hasReservedSuffix(value);
}

/**
 * The registrable domain of a host, such as `github.com` for
 * `api.github.com` or `acme.github.io` for `x.acme.github.io`. Null for a
 * public suffix itself, where anyone can register a name.
 */
function registrableDomain(host: string) {
  return getDomain(host, PUBLIC_SUFFIXES);
}

function hostRuleDomain(whenHost: string) {
  return whenHost.startsWith("*.") ? whenHost.slice(2) : whenHost;
}

function isHostRule(whenHost: string) {
  return isDomainName(hostRuleDomain(whenHost));
}

/** A rule on a public suffix would match hosts anyone can register. */
function isRegistrableHostRule(whenHost: string) {
  return registrableDomain(hostRuleDomain(whenHost)) !== null;
}

/**
 * Whether a host template stays within the address the user saved: it ends
 * with `{host}`, or it stays within the registrable domain its rule matched,
 * and under a `*.` rule it names the label `*` matched, so it reaches the
 * user's own organisation.
 */
function hostTemplateProblem(template: string, whenHost: string | undefined) {
  // whenHost's own message says what is wrong with it.
  if (whenHost && !(isHostRule(whenHost) && isRegistrableHostRule(whenHost))) {
    return undefined;
  }
  const labels = template.split(".");
  const wildcard = whenHost?.startsWith("*.") ?? false;
  for (const [index, label] of labels.entries()) {
    if (label === "{host}" && index === labels.length - 1) continue;
    if (label === "{match}" && wildcard) continue;
    if (!HOST_LABEL.test(label)) {
      return "A derived host is made of host labels, {match} when whenHost starts with *., and {host} last.";
    }
  }
  const matches = labels.filter((label) => label === "{match}").length;
  if (matches > 1) return "A derived host holds {match} at most once.";
  if (labels.at(-1) === "{host}") return undefined;
  if (wildcard && matches === 0) {
    return "Under a *. rule, a derived host names {match}, so it reaches the user's own host.";
  }
  const anchor = whenHost && hostRuleDomain(whenHost);
  const host = template.replace("{match}", "x");
  if (
    !anchor ||
    (template !== anchor && !template.endsWith(`.${anchor}`)) ||
    !isPublicDomainName(host) ||
    registrableDomain(host) !== registrableDomain(anchor)
  ) {
    return "A derived host stays within the address the user saved: end it with {host}, or stay within the domain whenHost names.";
  }
  return undefined;
}

const PATH_PREFIX = /^(?:\/[A-Za-z0-9\-._~!$&'()+,=:@]+)+$/;

export const pluginDerivedHostFormSchema = strictObject({
  /**
   * The base host this form applies to: a host such as `github.com`, or
   * `*.` and a domain, such as `*.visualstudio.com`, where `*` matches one
   * label. Without it, the form applies to any base host, and must be last.
   */
  whenHost: z
    .string()
    .max(253)
    .refine(
      isHostRule,
      "whenHost is a host such as dev.azure.com, or *. and a domain such as *.visualstudio.com.",
    )
    .refine(
      isRegistrableHostRule,
      "whenHost may not be a public suffix such as github.io or co.uk, where anyone can register a name.",
    )
    .optional(),
  /**
   * The host to send to: `{host}` is the base host and `{match}` the label
   * `*` matched, such as `vssps.{host}` or `{match}.vssps.visualstudio.com`.
   */
  host: z.string().min(1).max(253),
  /** A path the broker puts before every request path, such as `/api/v3`. */
  pathPrefix: z
    .string()
    .max(200)
    .refine(
      (prefix) => PATH_PREFIX.test(prefix) && isEndpointPattern(prefix),
      "A path prefix is a literal path such as /api/v3.",
    )
    .optional(),
  /** Whether the base address's own path, such as `/acme`, comes first. */
  keepBasePath: z.boolean().default(true),
}).superRefine((form, context) => {
  const problem = hostTemplateProblem(form.host, form.whenHost);
  if (problem) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["host"],
      message: problem,
    });
  }
});
export type PluginDerivedHostForm = z.infer<typeof pluginDerivedHostFormSchema>;

export const pluginDerivedHostSchema = strictObject({
  id: z.string().regex(/^[a-z][a-zA-Z0-9-]{0,39}$/),
  /** What the Access section calls the host, such as "People search". */
  label: z.string().trim().min(1).max(80).optional(),
  /** Tried in order; the first whose `whenHost` matches the base host wins. */
  forms: z.array(pluginDerivedHostFormSchema).min(1).max(5),
  endpoints: z.array(pluginEndpointSchema).max(200).default([]),
}).superRefine((host, context) => {
  host.forms.forEach((form, index) => {
    if (!form.whenHost && index !== host.forms.length - 1) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["forms", index, "whenHost"],
        message: "Only the last form of a derived host may leave out whenHost.",
      });
    }
  });
});
export type PluginDerivedHost = z.infer<typeof pluginDerivedHostSchema>;

/**
 * The address the broker sends a derived host's requests to, for a base
 * address the user saved, or undefined when no form applies to its host. The
 * base address's port stays only when the host does.
 */
export function deriveHostAddress(
  derivedHost: Pick<PluginDerivedHost, "forms">,
  baseAddress: string,
): string | undefined {
  let base: URL;
  try {
    base = new URL(baseAddress);
  } catch {
    return undefined;
  }
  if (base.protocol !== "https:" && base.protocol !== "http:") return undefined;
  const baseHost = base.hostname.toLowerCase();
  for (const form of derivedHost.forms) {
    let match = "";
    if (form.whenHost?.startsWith("*.")) {
      const suffix = `.${form.whenHost.slice(2)}`;
      match = baseHost.slice(0, -suffix.length);
      if (!baseHost.endsWith(suffix) || !match || match.includes(".")) {
        continue;
      }
    } else if (form.whenHost && form.whenHost !== baseHost) {
      continue;
    }
    const host = form.host
      .replaceAll("{host}", baseHost)
      .replaceAll("{match}", match);
    // A base host on a public suffix, such as s3.amazonaws.com, could
    // otherwise send a {match} host to someone else's name under it.
    if (
      host !== baseHost &&
      (registrableDomain(host) === null ||
        registrableDomain(host) !== registrableDomain(baseHost))
    ) {
      return undefined;
    }
    const port = host === baseHost && base.port ? `:${base.port}` : "";
    const basePath =
      form.keepBasePath === false ? "" : base.pathname.replace(/\/+$/, "");
    return `${base.protocol}//${host}${port}${basePath}${form.pathPrefix ?? ""}`;
  }
  return undefined;
}

const secretFieldRef = fieldIdSchema;

/**
 * How the broker attaches a connection's credential. The body-field scheme
 * and generated secrets, designed in #219 for the team plugin, are reserved.
 */
export const pluginAuthSchema = z.discriminatedUnion(
  "scheme",
  [
    /** `Authorization: Bearer <secret>`. */
    strictObject({ scheme: z.literal("bearer"), secretField: secretFieldRef }),
    /** `Authorization: Basic base64(<user>:<secret>)`, as Jira's email and API token. */
    strictObject({
      scheme: z.literal("basic"),
      userField: fieldIdSchema,
      secretField: secretFieldRef,
    }),
    /** `Authorization: Basic base64(:<secret>)`, as an Azure DevOps personal access token. */
    strictObject({
      scheme: z.literal("patBasic"),
      secretField: secretFieldRef,
    }),
    /** One header built from a template, such as `X-Api-Key: {secret}`. */
    strictObject({
      scheme: z.literal("headerTemplate"),
      header: z.string().regex(/^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,100}$/),
      template: z.string().min(1).max(500),
      secretField: secretFieldRef,
    }),
    /**
     * The secret is the connection's whole address, as an ICS feed. The
     * plugin asks for it with an empty path, and never learns the address.
     */
    strictObject({
      scheme: z.literal("secretAddress"),
      secretField: secretFieldRef,
    }),
  ],
  {
    errorMap: (issue, context) => {
      if (
        issue.code === z.ZodIssueCode.invalid_union_discriminator &&
        (context.data as { scheme?: unknown } | undefined)?.scheme ===
          "bodyField"
      ) {
        return {
          message:
            "The body-field auth scheme is reserved, and this version of Ajour doesn't support it.",
        };
      }
      return { message: context.defaultError };
    },
  },
);
export type PluginAuth = z.infer<typeof pluginAuthSchema>;
export type PluginAuthScheme = PluginAuth["scheme"];

/** The headers an auth scheme sets, lowercase. */
export function authSchemeHeaders(auth: PluginAuth | undefined): string[] {
  switch (auth?.scheme) {
    case "bearer":
    case "basic":
    case "patBasic":
      return ["authorization"];
    case "headerTemplate":
      return [auth.header.toLowerCase()];
    default:
      return [];
  }
}

/**
 * Whether a plugin may not set the header: the fixed denylist and any header
 * the auth scheme sets always win over the manifest's list.
 */
export function isDeniedRequestHeader(
  name: string,
  auth: PluginAuth | undefined,
) {
  return isDeniedHeaderName(name, authSchemeHeaders(auth));
}

const headerNameSchema = z
  .string()
  .regex(/^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,100}$/, "Use a header name.");

const publicHostSchema = z
  .string()
  .refine(
    isPublicDomainName,
    "A public host is a public host name such as avatars.githubusercontent.com, without a scheme, path, wildcard, or a local name such as .local or .internal.",
  );

const processIdSchema = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,79}$/);
const processLiteralSchema = z
  .string()
  .max(1000)
  .regex(/^[^\x00\r\n]*$/)
  .refine(
    (value) => !/[\uD800-\uDFFF]/u.test(value),
    "Lone surrogates are not allowed.",
  );
const processSlotKindSchema = z.enum([
  "text",
  "id",
  "ref",
  "number",
  "https-url",
  "folder",
  // Filled by the host from the handoff's connection, never by the plugin.
  "connection-url",
  // Filled by the host with a start's hook URL (#726), never by the plugin.
  "hook-url",
]);
/**
 * A start's hook URL, written into a manifest literal at each `{url}`,
 * such as Claude Code's per-start `--settings` JSON, which names the URL
 * once per hook event. The literal is the
 * plugin author's, under the user's consent like any literal; the host
 * fills only the URL, whose characters need no escaping in JSON.
 */
const processHookUrlSchema = strictObject({
  kind: z.literal("hook-url"),
  name: processIdSchema,
  template: processLiteralSchema
    .refine(
      (value) => value.includes("{url}"),
      "A hook-url template holds {url} where the URL goes.",
    )
    .optional(),
});
const processEnumSchema = strictObject({
  kind: z.literal("enum"),
  name: processIdSchema,
  values: z
    .array(
      z
        .string()
        .min(1)
        .max(1000)
        .regex(/^[A-Za-z0-9_./:=+@][A-Za-z0-9_./:=+@-]*$/),
    )
    .min(1)
    .max(100)
    .refine(
      (values) => new Set(values).size === values.length,
      "Enum values must be unique.",
    ),
});
/** One argv element. Compact slots are whole elements, never interpolation. */
export const declaredArgumentSchema = z.union([
  processLiteralSchema.transform((value, context) => {
    if (!/[{}]/.test(value)) return { kind: "literal" as const, value };
    const match = /^\{([a-zA-Z][a-zA-Z0-9_-]{0,79}):([^{}:]+)\}$/.exec(value);
    const kind = processSlotKindSchema.safeParse(match?.[2]);
    const name = match?.[1];
    if (!name || !kind.success) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message:
          "Use a whole typed slot such as {title:text}, or an enum object.",
      });
      return z.NEVER;
    }
    return { kind: kind.data, name };
  }),
  processEnumSchema,
  processHookUrlSchema,
  strictObject({ kind: z.literal("literal"), value: processLiteralSchema }),
]);
export type DeclaredArgument = z.infer<typeof declaredArgumentSchema>;
export const declaredConditionalGroupSchema = strictObject({
  if: processIdSchema,
  args: z.array(declaredArgumentSchema).min(1).max(100),
}).superRefine((group, context) => {
  const hostFilled = group.args.find(
    (arg) =>
      (arg.kind === "connection-url" || arg.kind === "hook-url") &&
      arg.name === group.if,
  );
  if (hostFilled) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["if"],
      message: `A conditional group can't test a ${hostFilled.kind} slot: the host fills it, the plugin never passes it.`,
    });
  }
  if (
    !group.args.some((arg) => arg.kind !== "literal" && arg.name === group.if)
  ) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["if"],
      message: "A conditional group must contain the slot it tests.",
    });
  }
});
export type DeclaredConditionalGroup = z.infer<
  typeof declaredConditionalGroupSchema
>;
/**
 * A command's working folder (#761): a whole `{name:folder}` slot, filled and
 * resolved like a folder argument but never added to argv. It may share its
 * name with a folder argument, which then takes the same value.
 */
const declaredWorkingFolderSchema = z.string().transform((value, context) => {
  const name = /^\{([a-zA-Z][a-zA-Z0-9_-]{0,79}):folder\}$/.exec(value)?.[1];
  if (!name) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "A working folder is a whole folder slot such as {repo:folder}.",
    });
    return z.NEVER;
  }
  return { kind: "folder" as const, name };
});
export const declaredCommandSchema = strictObject({
  id: processIdSchema,
  executable: processIdSchema,
  args: z
    .array(z.union([declaredArgumentSchema, declaredConditionalGroupSchema]))
    .max(100),
  /** The folder slot the command runs in, instead of its first folder argument. */
  cwd: declaredWorkingFolderSchema.optional(),
  stdin: z.literal("text").optional(),
  mode: z.enum(["capture", "detached", "terminal", "session"]),
  timeoutSeconds: z.number().int().min(1).max(600).optional(),
  /** A session ends after this long without a send or read (#743). */
  idleTimeoutSeconds: z.number().int().min(1).max(3600).optional(),
}).superRefine((command, context) => {
  if (new TextEncoder().encode(JSON.stringify(command)).length > 12 * 1024)
    issue(context, [], "A command may use at most 12 KB.");
  if (command.mode !== "capture" && command.timeoutSeconds !== undefined)
    issue(
      context,
      ["timeoutSeconds"],
      "Only capture commands may declare a timeout.",
    );
  // A terminal command runs in another app, so Ajour can't write its stdin,
  // and a session takes its lines through `session.send`.
  if (
    (command.mode === "terminal" || command.mode === "session") &&
    command.stdin !== undefined
  )
    issue(
      context,
      ["stdin"],
      "Only capture and detached commands may declare stdin.",
    );
  if (command.mode === "session" && command.idleTimeoutSeconds === undefined)
    issue(
      context,
      ["idleTimeoutSeconds"],
      "A session command declares its idle timeout.",
    );
  if (command.mode !== "session" && command.idleTimeoutSeconds !== undefined)
    issue(
      context,
      ["idleTimeoutSeconds"],
      "Only session commands may declare this field.",
    );
  const slots = new Set<string>();
  for (const arg of command.args.flatMap((arg) =>
    "if" in arg ? arg.args : [arg],
  )) {
    if (arg.kind === "literal") continue;
    if (slots.has(arg.name))
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["args"],
        message: `Duplicate slot "${arg.name}".`,
      });
    slots.add(arg.name);
  }
  const cwd = command.cwd;
  if (cwd) {
    // The working folder is always needed, so its slot can't be optional.
    if (
      command.args.some(
        (arg) =>
          "if" in arg &&
          (arg.if === cwd.name ||
            arg.args.some((a) => a.kind !== "literal" && a.name === cwd.name)),
      )
    )
      issue(
        context,
        ["cwd"],
        "A working folder's slot can't sit in a conditional group: the command always needs it.",
      );
    if (
      command.args.some(
        (arg) =>
          !("if" in arg) &&
          arg.kind !== "literal" &&
          arg.name === cwd.name &&
          arg.kind !== "folder",
      )
    )
      issue(
        context,
        ["cwd"],
        `The working folder names "${cwd.name}", which the arguments use as another kind: it must be a folder slot.`,
      );
  }
});
/** Parsed declaration for the process broker, with typed slots and groups. */
export type DeclaredCommand = z.infer<typeof declaredCommandSchema>;
/** Whether the command receives a handoff's hook URL, in a group or not. */
export function commandUsesHookUrl(command: DeclaredCommand) {
  return command.args
    .flatMap((arg) => ("if" in arg ? arg.args : [arg]))
    .some((arg) => arg.kind === "hook-url");
}
/**
 * Whether the plugin declares a command that receives a handoff's hook URL,
 * so its threads can tell Ajour they changed (#726).
 */
export function declaresHookUrl(manifest: {
  processes?: { commands: DeclaredCommand[] };
}) {
  return (manifest.processes?.commands ?? []).some(commandUsesHookUrl);
}
const refusedExecutables = new Set(
  "cmd command powershell pwsh sh bash zsh fish dash ksh csh tcsh wsl wscript cscript mshta rundll32 regsvr32 conhost start explorer".split(
    " ",
  ),
);

export const executableNameSchema = z
  .string()
  .min(1)
  .max(100)
  .regex(/^[A-Za-z0-9_][A-Za-z0-9_.+-]*$/)
  .refine(
    (name) => !/[. ]$/.test(name),
    "Use a bare executable name, never a path.",
  )
  .refine((name) => {
    const normalized = name.toLowerCase();
    return (
      !/\.(ps1|vbs|js|wsf|hta|msc|cpl|scr|pif)$/.test(normalized) &&
      !refusedExecutables.has(
        normalized.replace(
          /\.(exe|cmd|bat|com|ps1|vbs|js|wsf|msc|cpl|scr|pif|hta)$/,
          "",
        ),
      )
    );
  }, "Shells and script hosts cannot be declared.");
const refusedSchemes = new Set([
  "http",
  "https",
  "file",
  "javascript",
  "data",
  "vbscript",
  "about",
  "blob",
  "ajour",
  "ajour-plugin",
  "app",
  ..."search search-ms shell view-source devtools filesystem chrome chrome-extension edge res its mk ftp smb nfs jar ldap telnet ssh".split(
    " ",
  ),
]);
export const pluginProcessesSchema = strictObject({
  executables: z
    .record(
      processIdSchema,
      strictObject({ names: z.array(executableNameSchema).min(1).max(10) }),
    )
    .default({}),
  undeclaredCommands: z.literal(true).optional(),
  commands: z.array(declaredCommandSchema).max(256).default([]),
  openSchemes: z
    .array(
      z
        .string()
        .max(64)
        .regex(/^[a-z][a-z0-9+.-]*$/)
        .refine(
          (scheme) => !scheme.startsWith("ms-") && !refusedSchemes.has(scheme),
          "This scheme cannot be declared by a plugin.",
        ),
    )
    .max(30)
    .default([]),
}).superRefine((processes, context) => {
  if (new TextEncoder().encode(JSON.stringify(processes)).length > 256 * 1024)
    issue(context, [], "The processes block may use at most 256 KB.");
  if (Object.keys(processes.executables).length > 256)
    issue(context, ["executables"], "Declare at most 256 executables.");
  const ids = new Set<string>();
  processes.commands.forEach((command, index) => {
    if (ids.has(command.id))
      issue(
        context,
        ["commands", index, "id"],
        `Duplicate command "${command.id}".`,
      );
    ids.add(command.id);
    if (!Object.hasOwn(processes.executables, command.executable))
      issue(
        context,
        ["commands", index, "executable"],
        "Declare the executable this command uses.",
      );
  });
});
export type PluginProcesses = z.infer<typeof pluginProcessesSchema>;

export const pluginNetworkSchema = strictObject({
  /** Absent when the plugin's requests carry no credential. */
  auth: pluginAuthSchema.optional(),
  /**
   * The connection field that holds the address every request is relative
   * to. A request may not climb above its path. `allowOnPremises` lets the
   * user mark a connection as on-premises, so private addresses are allowed.
   */
  baseAddress: strictObject({
    field: fieldIdSchema,
    allowOnPremises: z.boolean().default(false),
  }).optional(),
  /** The endpoints the plugin may call on the base address. */
  endpoints: z.array(pluginEndpointSchema).max(200).default([]),
  derivedHosts: z.array(pluginDerivedHostSchema).max(10).default([]),
  /** Request headers the plugin may set, beyond what the broker sets. */
  requestHeaders: z.array(headerNameSchema).max(30).default([]),
  /** Hosts `ajour.publicFetch` may reach, over https and without credentials. */
  publicHosts: z.array(publicHostSchema).max(20).default([]),
});
export type PluginNetwork = z.infer<typeof pluginNetworkSchema>;

/**
 * The connection fields the broker builds a request from: the base address,
 * which every derived host comes from too, and the auth scheme's fields. Only
 * the user sets them. A plugin's validation answer can't change one, so it
 * can't send the saved credential to an address or as a user of its choosing.
 */
export function pluginNetworkFieldIds(
  network: PluginNetwork | undefined,
): string[] {
  const ids = new Set<string>();
  if (network?.baseAddress) ids.add(network.baseAddress.field);
  if (network?.auth) {
    ids.add(network.auth.secretField);
    if (network.auth.scheme === "basic") ids.add(network.auth.userField);
  }
  return [...ids];
}

/**
 * A choice each connection makes about what it may do, such as Azure
 * DevOps's "Edit work items". Every choice starts off; `always` marks one
 * that can't be turned off and is listed only to name the scope it needs.
 */
export const pluginConnectionAccessChoiceSchema = strictObject({
  id: accessChoiceIdSchema,
  label: z.string().trim().min(1).max(80),
  description: z.string().trim().max(300).optional(),
  /** The token scope the choice needs, in the source tool's words. */
  tokenScope: z.string().trim().min(1).max(200).optional(),
  always: z.boolean().default(false),
  /** The plugin operations the choice unlocks, such as `writeSettle`. */
  operations: z
    .array(z.string().regex(/^[a-z][A-Za-z0-9]{0,62}$/))
    .max(50)
    .default([]),
});
export type PluginConnectionAccessChoice = z.infer<
  typeof pluginConnectionAccessChoiceSchema
>;

export const pluginRuntimeSchema = strictObject({
  /** "Load when needed" or "Always ready". The user may change it. */
  start: pluginStartModeSchema.default("whenNeeded"),
  /** The default memory ceiling. Without it, Ajour's default applies. */
  memoryCeilingMb: z
    .number()
    .int()
    .min(PLUGIN_MEMORY_CEILING_MB.min)
    .max(PLUGIN_MEMORY_CEILING_MB.max)
    .optional(),
});
export type PluginRuntime = z.infer<typeof pluginRuntimeSchema>;

/**
 * The Ajour MCP tools an agent task may declare: the window's data tools,
 * and the two reads the local API answers itself (#1023, #1024). Never
 * create_scheduled_task or delete_scheduled_task: a plugin's task could plant
 * a lasting prompt that later runs with every tool, or delete the user's.
 * Nor the agent task tools (#1038): a task never starts another one.
 */
type DeclarableApiRead = Exclude<
  keyof typeof apiReadToolInputSchemas,
  "list_agent_tasks"
>;
export const agentTaskMcpToolNames = [
  ...Object.keys(readToolInputSchemas),
  ...Object.keys(writeToolInputSchemas),
  ...Object.keys(apiReadToolInputSchemas).filter(
    (name) => name !== "list_agent_tasks",
  ),
] as [string, ...string[]];
const agentTaskMcpToolSchema = z.enum(
  agentTaskMcpToolNames as [
    (
      | keyof typeof readToolInputSchemas
      | keyof typeof writeToolInputSchemas
      | DeclarableApiRead
    ),
    ...(
      | keyof typeof readToolInputSchemas
      | keyof typeof writeToolInputSchemas
      | DeclarableApiRead
    )[],
  ],
);
export type AgentTaskMcpTool = z.infer<typeof agentTaskMcpToolSchema>;

/** An agent task, which now declares the MCP tools its run may use. */
export const pluginApi4AgentTaskSchema = agentTaskObjectSchema
  .extend({
    settings: z.array(pluginApi4FieldSchema).max(20).default([]),
    tools: z.array(agentTaskMcpToolSchema).max(agentTaskMcpToolNames.length),
  })
  .superRefine(checkAgentTaskWeekLink);
export type PluginApi4AgentTask = z.infer<typeof pluginApi4AgentTaskSchema>;

export const pluginApi4CapabilitiesSchema = pluginCapabilitiesObjectSchema
  .extend({
    agentTask: z
      .object({ tasks: z.array(pluginApi4AgentTaskSchema).min(1).max(10) })
      .optional(),
    handoff: handoffCapabilitySchema(pluginApi4FieldSchema),
    /**
     * A project data shape, with data shape API 1's dataset contract. It
     * moves into the main manifest and runs in the shared runtime.
     */
    projectDataShape: projectDataShapeDefinitionSchema.optional(),
    // `projectSource` (#504) and `timeSync` (#691) come from the shared
    // object: API 3 refuses them. Their contracts are in `project-source.ts`
    // and `time-sync.ts`.
  })
  .superRefine((capabilities, context) => {
    if (
      capabilities.timeSync !== undefined &&
      capabilities.projectSource === undefined
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["timeSync"],
        message:
          "The timeSync capability needs projectSource: it syncs the entries on the projects the connection manages.",
      });
    }
    if (capabilities.team !== undefined) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["team"],
        message:
          "The team capability stays on plugin API 3 until generated secrets ship.",
      });
    }
    if (Object.values(capabilities).every((value) => value === undefined)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message:
          "A plugin must declare at least one capability: connector, codeHost, calendar, projectSource, agentTask, projectProperties, taskProperties or projectDataShape.",
      });
    }
  });
export type PluginApi4Capabilities = z.infer<
  typeof pluginApi4CapabilitiesSchema
>;

function issue(
  context: z.RefinementCtx,
  path: (string | number)[],
  message: string,
) {
  context.addIssue({ code: z.ZodIssueCode.custom, path, message });
}

/**
 * A `typeOverrides` field is a connection field that names, in `overrides`,
 * the text connection fields an item type can replace. The form edits it
 * per type, so it is never secret or required, and it has no place among an
 * agent task's or a handoff tool's settings.
 */
function checkTypeOverrides(
  manifest: {
    connectionFields: readonly PluginApi4Field[];
    capabilities: {
      agentTask?: {
        tasks: readonly { settings: readonly PluginApi4Field[] }[];
      };
      handoff?: { tools: readonly { settings: readonly PluginApi4Field[] }[] };
    };
  },
  context: z.RefinementCtx,
) {
  const fields = new Map(
    manifest.connectionFields.map((field) => [field.id, field]),
  );
  manifest.connectionFields.forEach((field, index) => {
    const path = ["connectionFields", index];
    if (field.type !== "typeOverrides") {
      if (field.overrides) {
        issue(
          context,
          [...path, "overrides"],
          `Only a typeOverrides field takes overrides, and "${field.id}" is a ${field.type} field.`,
        );
      }
      return;
    }
    const name = `The typeOverrides field "${field.id}"`;
    if (field.secret || field.required) {
      issue(context, path, `${name} can't be secret or required.`);
    }
    if (!field.overrides) {
      issue(
        context,
        [...path, "overrides"],
        `${name} needs overrides: the ids of the text fields an item type can replace.`,
      );
      return;
    }
    for (const id of field.overrides) {
      const target = fields.get(id);
      if (!target || target.type !== "text" || target.secret) {
        issue(
          context,
          [...path, "overrides"],
          `${name} can only override a text connection field that isn't secret, and "${id}" isn't one.`,
        );
      }
    }
  });

  const settingsLists = [
    ...(manifest.capabilities.agentTask?.tasks ?? []).map(
      (task, index) =>
        [["capabilities", "agentTask", "tasks", index], task.settings] as const,
    ),
    ...(manifest.capabilities.handoff?.tools ?? []).map(
      (tool, index) =>
        [["capabilities", "handoff", "tools", index], tool.settings] as const,
    ),
  ];
  for (const [path, settings] of settingsLists) {
    settings.forEach((field, index) => {
      if (field.type === "typeOverrides") {
        issue(
          context,
          [...path, "settings", index],
          `The typeOverrides field "${field.id}" belongs in connectionFields.`,
        );
      }
    });
  }
}

function checkNetwork(
  manifest: {
    connectionFields: readonly PluginApi4Field[];
    network?: PluginNetwork;
    connectionAccess: readonly PluginConnectionAccessChoice[];
  },
  context: z.RefinementCtx,
) {
  const network = manifest.network;
  if (!network) return;
  const fields = new Map(
    manifest.connectionFields.map((field) => [field.id, field] as const),
  );
  const { auth, baseAddress } = network;

  if (auth) {
    if (!fields.get(auth.secretField)?.secret) {
      issue(
        context,
        ["network", "auth", "secretField"],
        `The auth scheme's secret field "${auth.secretField}" must be a secret connection field.`,
      );
    }
    if (auth.scheme === "basic" && !fields.has(auth.userField)) {
      issue(
        context,
        ["network", "auth", "userField"],
        `The auth scheme's user field "${auth.userField}" is not a connection field.`,
      );
    }
    if (auth.scheme === "headerTemplate") {
      if (auth.template.split("{secret}").length !== 2) {
        issue(
          context,
          ["network", "auth", "template"],
          "A header template holds {secret} exactly once.",
        );
      }
      const header = auth.header.toLowerCase();
      if (
        ["host", "forwarded"].includes(header) ||
        DENIED_REQUEST_HEADER_PREFIXES.some((prefix) =>
          header.startsWith(prefix),
        )
      ) {
        issue(
          context,
          ["network", "auth", "header"],
          `A header template may not set the ${auth.header} header.`,
        );
      }
    }
  }

  if (auth?.scheme === "secretAddress") {
    if (
      baseAddress ||
      network.endpoints.length > 0 ||
      network.derivedHosts.length > 0
    ) {
      issue(
        context,
        ["network"],
        "A secret address is the connection's whole address: it has no base address, endpoints or derived hosts.",
      );
    }
  } else if (
    !baseAddress &&
    (auth || network.endpoints.length > 0 || network.derivedHosts.length > 0)
  ) {
    issue(
      context,
      ["network", "baseAddress"],
      "A connection with a credential or endpoints needs a base address.",
    );
  }

  if (baseAddress) {
    const field = fields.get(baseAddress.field);
    if (!field || field.type !== "url" || field.secret) {
      issue(
        context,
        ["network", "baseAddress", "field"],
        `The base address field "${baseAddress.field}" must be a url connection field that is not secret.`,
      );
    }
  }

  const hostIds = new Set<string>();
  network.derivedHosts.forEach((host, index) => {
    if (hostIds.has(host.id)) {
      issue(
        context,
        ["network", "derivedHosts", index, "id"],
        `Two derived hosts use the id "${host.id}".`,
      );
    }
    hostIds.add(host.id);
  });

  network.requestHeaders.forEach((header, index) => {
    if (isDeniedRequestHeader(header, auth)) {
      issue(
        context,
        ["network", "requestHeaders", index],
        `A plugin may not set the ${header} header.`,
      );
    }
  });

  const choices = new Set(manifest.connectionAccess.map((choice) => choice.id));
  const endpoints: [PluginEndpoint, (string | number)[]][] = [
    ...network.endpoints.map(
      (endpoint, index) =>
        [endpoint, ["network", "endpoints", index]] as [
          PluginEndpoint,
          (string | number)[],
        ],
    ),
    ...network.derivedHosts.flatMap((host, hostIndex) =>
      host.endpoints.map(
        (endpoint, index) =>
          [
            endpoint,
            ["network", "derivedHosts", hostIndex, "endpoints", index],
          ] as [PluginEndpoint, (string | number)[]],
      ),
    ),
  ];
  for (const [endpoint, path] of endpoints) {
    if (endpoint.access && !choices.has(endpoint.access)) {
      issue(
        context,
        [...path, "access"],
        `The endpoint names the access choice "${endpoint.access}", which the manifest doesn't declare.`,
      );
    }
  }
}

/**
 * A handoff tool that uses a connection reaches it through the broker, so
 * the plugin declares connection fields and a network, as every networked
 * capability does. A `connection-url` slot is filled from the connection's
 * base address, so it needs one, and a tool whose operations have a
 * connection. A tool that posts hooks needs a command that receives the
 * hook URL, and must follow state, since a hook only makes Ajour read it.
 */
function checkHandoffConnections(
  manifest: {
    connectionFields: readonly PluginApi4Field[];
    network?: PluginNetwork;
    capabilities: PluginApi4Capabilities;
    processes?: PluginProcesses;
  },
  context: z.RefinementCtx,
) {
  const tools = manifest.capabilities.handoff?.tools ?? [];
  const connected = tools.some((tool) => tool.connection === "required");
  tools.forEach((tool, index) => {
    if (tool.connection !== "required") return;
    const path = ["capabilities", "handoff", "tools", index, "connection"];
    if (manifest.connectionFields.length === 0)
      issue(
        context,
        path,
        `The handoff tool "${tool.id}" uses a connection, so the plugin needs connection fields.`,
      );
    if (!manifest.network)
      issue(
        context,
        path,
        `The handoff tool "${tool.id}" uses a connection, so the plugin needs a network declaration.`,
      );
  });
  const hookUrl = declaresHookUrl(manifest);
  tools.forEach((tool, index) => {
    if (!tool.hooks) return;
    const path = ["capabilities", "handoff", "tools", index, "hooks"];
    if (!hookUrl)
      issue(
        context,
        path,
        `The handoff tool "${tool.id}" posts hooks, so the plugin needs a command with a hook-url slot.`,
      );
    if (tool.followsState === false)
      issue(
        context,
        path,
        `The handoff tool "${tool.id}" doesn't follow state, so its hooks would never be read.`,
      );
  });
  manifest.processes?.commands.forEach((command, index) => {
    if (commandUsesHookUrl(command) && !manifest.capabilities.handoff)
      issue(
        context,
        ["processes", "commands", index, "args"],
        "A hook-url slot is filled only when a handoff starts: only a plugin with the handoff capability has one.",
      );
  });
  manifest.processes?.commands.forEach((command, index) => {
    const usesConnection = command.args
      .flatMap((arg) => ("if" in arg ? arg.args : [arg]))
      .some((arg) => arg.kind === "connection-url");
    if (!usesConnection) return;
    const path = ["processes", "commands", index, "args"];
    if (!manifest.network?.baseAddress)
      issue(
        context,
        path,
        "A connection-url slot needs a base address to fill it from: declare network.baseAddress.",
      );
    if (!connected)
      issue(
        context,
        path,
        "A connection-url slot is filled only during an operation with a connection: only a handoff tool that uses a connection has one.",
      );
  });
}

/** Whether the plugin runs code: everything but agent tasks and project properties. */
function api4RunsCode(capabilities: PluginApi4Capabilities) {
  return (
    capabilities.handoff !== undefined ||
    capabilities.connector !== undefined ||
    capabilities.codeHost !== undefined ||
    capabilities.calendar !== undefined ||
    capabilities.projectSource !== undefined ||
    capabilities.projectDataShape !== undefined
  );
}

export const pluginApi4ManifestSchema = strictObject(
  {
    /** A JSON schema reference for editors. Ajour ignores it. */
    $schema: z.string().max(500).optional(),
    ...pluginManifestObjectSchema.shape,
    apiVersion: z.literal(PLUGIN_API_4),
    connectionFields: z.array(pluginApi4FieldSchema).max(50).default([]),
    capabilities: pluginApi4CapabilitiesSchema,
    network: pluginNetworkSchema.optional(),
    processes: pluginProcessesSchema.optional(),
    connectionAccess: z
      .array(pluginConnectionAccessChoiceSchema)
      .max(10)
      .default([]),
    runtime: pluginRuntimeSchema.default({}),
  },
  {
    signIn:
      "Sign-in is reserved, and this version of Ajour doesn't support it.",
  },
).superRefine((manifest, context) => {
  if (api4RunsCode(manifest.capabilities) && !manifest.entrypoint) {
    issue(
      context,
      ["entrypoint"],
      "A plugin that runs code needs an entrypoint.",
    );
  }
  const { connector, codeHost, calendar, projectSource } =
    manifest.capabilities;
  if (
    (connector || codeHost || calendar || projectSource) &&
    manifest.connectionFields.length === 0
  ) {
    issue(
      context,
      ["connectionFields"],
      "A backlog, code host, calendar or project source plugin needs connection fields.",
    );
  }
  const choiceIds = new Set<string>();
  manifest.connectionAccess.forEach((choice, index) => {
    if (choiceIds.has(choice.id)) {
      issue(
        context,
        ["connectionAccess", index, "id"],
        `Two access choices use the id "${choice.id}".`,
      );
    }
    choiceIds.add(choice.id);
  });
  if (manifest.capabilities.projectDataShape && manifest.processes)
    issue(
      context,
      ["processes"],
      "A project data shape may not declare processes.",
    );
  checkNetwork(manifest, context);
  checkHandoffConnections(manifest, context);
  checkTypeOverrides(manifest, context);
});
export type PluginApi4Manifest = z.infer<typeof pluginApi4ManifestSchema>;
export type PluginApi4ManifestInput = z.input<typeof pluginApi4ManifestSchema>;

/** Whether a manifest the host admitted is an API 4 one. */
export function isPluginApi4Manifest(manifest: {
  apiVersion: number;
}): manifest is PluginApi4Manifest {
  return manifest.apiVersion === PLUGIN_API_4;
}

/**
 * The connection an API 4 plugin's operations receive. `config` holds only
 * the fields that are not secret, and `access` the connection's access
 * choices that are on.
 */
export const pluginApi4ConnectionSchema = z.object({
  id: z.string().min(1).max(120),
  pluginId: z.string().min(1).max(120),
  label: z.string().min(1).max(120),
  tenantLabel: z.string().min(1).max(120),
  autoSync: z.boolean(),
  autoSyncIntervalMinutes: z.number().int().min(1).max(1440),
  connectedAt: z.number().int().positive(),
  lastSyncAt: z.number().int().positive().optional(),
  config: pluginFieldValuesSchema,
  access: z.array(accessChoiceIdSchema).max(10),
});
export type PluginApi4Connection = z.infer<typeof pluginApi4ConnectionSchema>;
