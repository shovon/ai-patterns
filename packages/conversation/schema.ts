// No dependencies. The code here uses no message, part or provider: it is
// about schemas and JSON alone, and the comments say what each piece is for.
// A schema is JSON Schema, as plain data. What is here types a value by one,
// checks a value against one, takes one apart for an API that wants it another
// way, and reads JSON that is still being written.
//
// `conversation.ts` exports all of it again, so it is imported from the
// package like everything else.

// ── Schemas: one description of a tool's input, or of an answer ─────────────
//
// A tool's schema is JSON Schema, because that is what a model is told. The
// same schema types the input of a call (Infer) and is what that input is
// checked against (parse), so the three cannot disagree. An answer's schema
// works the same way. They read one subset:
//
//   type (a single name), properties, required, additionalProperties (true or
//   false), items, enum and const (of strings, numbers, booleans and null),
//   anyOf, minLength, maxLength, minimum, maximum, minItems, maxItems.
//
// A keyword constrains only the kind of value it is about, as JSON Schema
// says: `minLength` says nothing of a number. description, title, default,
// examples, $schema and $comment are for the reader and assert nothing. Any
// other keyword is refused when something is parsed against the schema,
// because the model would be told something that is never enforced. That is a
// mistake in the schema, not in what the model sent, and `isSchemaError` tells
// the two apart. A tool that needs more has its input checked your own way.

type Needed<S> = S extends { required: readonly (infer K)[] } ? K : never;
type Flat<T> = { [K in keyof T]: T[K] };

/**
 * The type of every value a schema accepts. Where the schema says more than
 * this can follow, the type is wider, never wrong.
 *
 * It reads the schema's literal types. Written where it is parsed against, a
 * schema keeps them; held in a variable it needs `as const`, or the type is
 * `unknown`.
 */
export type Infer<S> = S extends { const: infer C }
  ? C
  : S extends { enum: readonly (infer E)[] }
    ? E
    : S extends { anyOf: readonly (infer A)[] }
      ? A extends unknown
        ? Infer<A>
        : never
      : S extends { type: "string" }
        ? string
        : S extends { type: "number" | "integer" }
          ? number
          : S extends { type: "boolean" }
            ? boolean
            : S extends { type: "null" }
              ? null
              : S extends { type: "array" }
                ? S extends { items: infer I }
                  ? Infer<I>[]
                  : unknown[]
                : S extends { type: "object" }
                  ? S extends { properties: infer P }
                    ? Flat<
                        {
                          -readonly [K in keyof P as K extends Needed<S>
                            ? K
                            : never]: Infer<P[K]>;
                        } & {
                          -readonly [K in keyof P as K extends Needed<S>
                            ? never
                            : K]?: Infer<P[K]>;
                        }
                      >
                    : { [key: string]: unknown }
                  : unknown;

/** What is wrong with a value, in words for the model; nothing if it fits. `at` is where the value sits. */
type Check = (value: unknown, at: string) => readonly string[];

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isPlain = (value: unknown) =>
  value === null || ["string", "number", "boolean"].includes(typeof value);

const named = (at: string) => at || "value";
const within = (at: string, key: string) => (at ? `${at}.${key}` : key);
// A mistake in a schema itself. It goes by its own name, so it can be told from what a model got wrong.
const schemaError = (says: string) =>
  Object.assign(new Error(`schema: ${says}`), { name: "SchemaError" });
const malformed = (keyword: string, wants: string) =>
  schemaError(`the keyword "${keyword}" must be ${wants}`);

const kinds: Record<
  string,
  { called: string; is: (value: unknown) => boolean }
> = {
  string: { called: "a string", is: (value) => typeof value === "string" },
  number: {
    called: "a number",
    is: (value) => typeof value === "number" && Number.isFinite(value),
  },
  integer: { called: "an integer", is: Number.isInteger },
  boolean: { called: "a boolean", is: (value) => typeof value === "boolean" },
  null: { called: "null", is: (value) => value === null },
  array: { called: "an array", is: Array.isArray },
  object: { called: "an object", is: isRecord },
};

// What a bound measures. Each is undefined for a value of another kind, which the bound then leaves alone.
const length = (value: unknown) =>
  typeof value === "string" ? [...value].length : undefined; // characters, not UTF-16 units
const amount = (value: unknown) =>
  typeof value === "number" ? value : undefined;
const count = (value: unknown) =>
  Array.isArray(value) ? value.length : undefined;
const least = (size: number, limit: number) => size >= limit;
const most = (size: number, limit: number) => size <= limit;

const bound =
  (
    keyword: string,
    measure: (value: unknown) => number | undefined,
    fits: (size: number, limit: number) => boolean,
    says: (limit: number) => string,
  ) =>
  (limit: unknown): Check => {
    if (typeof limit !== "number") throw malformed(keyword, "a number");
    return (value, at) => {
      const size = measure(value);
      return size === undefined || fits(size, limit)
        ? []
        : [`${named(at)} must ${says(limit)}`];
    };
  };

const oneOf =
  (options: readonly unknown[]): Check =>
  (value, at) =>
    options.includes(value)
      ? []
      : [
          `${named(at)} must be ${options.map((option) => JSON.stringify(option)).join(" or ")}`,
        ];

// Every keyword that is enforced: given what the schema says for it, the check it stands for.
const keywords: Record<
  string,
  (given: unknown, schema: Record<string, unknown>) => Check
> = {
  type: (name) => {
    const kind =
      typeof name === "string" && Object.hasOwn(kinds, name)
        ? kinds[name]
        : undefined;
    if (!kind)
      throw malformed("type", `one of ${Object.keys(kinds).join(", ")}`);
    return (value, at) =>
      kind.is(value) ? [] : [`${named(at)} must be ${kind.called}`];
  },
  properties: (properties) => {
    if (!isRecord(properties))
      throw malformed("properties", "an object of schemas");
    const checks = Object.entries(properties).map(
      ([key, schema]) => [key, checker(schema)] as const,
    );
    return (value, at) =>
      isRecord(value)
        ? checks.flatMap(([key, check]) =>
            Object.hasOwn(value, key) ? check(value[key], within(at, key)) : [],
          )
        : [];
  },
  required: (keys) => {
    if (!Array.isArray(keys) || !keys.every((key) => typeof key === "string"))
      throw malformed("required", "a list of names");
    return (value, at) =>
      isRecord(value)
        ? keys
            .filter((key) => !Object.hasOwn(value, key))
            .map((key) => `${within(at, key)} is missing`)
        : [];
  },
  additionalProperties: (allowed, schema) => {
    if (typeof allowed !== "boolean")
      throw malformed("additionalProperties", "true or false");
    const known = isRecord(schema.properties) ? schema.properties : {};
    return (value, at) =>
      allowed || !isRecord(value)
        ? []
        : Object.keys(value)
            .filter((key) => !Object.hasOwn(known, key))
            .map((key) => `${within(at, key)} is not expected`);
  },
  items: (schema) => {
    const check = checker(schema);
    return (value, at) =>
      Array.isArray(value)
        ? value.flatMap((item, i) => check(item, `${named(at)}[${i}]`))
        : [];
  },
  enum: (options) => {
    if (
      !Array.isArray(options) ||
      options.length === 0 ||
      !options.every(isPlain)
    )
      throw malformed("enum", "a list of strings, numbers, booleans or null");
    return oneOf(options);
  },
  const: (only) => {
    if (!isPlain(only))
      throw malformed("const", "a string, a number, a boolean or null");
    return oneOf([only]);
  },
  anyOf: (schemas) => {
    if (!Array.isArray(schemas) || schemas.length === 0)
      throw malformed("anyOf", "a list of schemas");
    const checks = schemas.map(checker);
    return (value, at) => {
      const tried = checks.map((check) => check(value, at));
      return tried.some((wrong) => wrong.length === 0)
        ? []
        : [tried.map((wrong) => wrong.join(" and ")).join(", or ")];
    };
  },
  minLength: bound(
    "minLength",
    length,
    least,
    (limit) => `be ${limit} or more characters long`,
  ),
  maxLength: bound(
    "maxLength",
    length,
    most,
    (limit) => `be ${limit} or fewer characters long`,
  ),
  minimum: bound("minimum", amount, least, (limit) => `be ${limit} or more`),
  maximum: bound("maximum", amount, most, (limit) => `be ${limit} or less`),
  minItems: bound(
    "minItems",
    count,
    least,
    (limit) => `have ${limit} or more items`,
  ),
  maxItems: bound(
    "maxItems",
    count,
    most,
    (limit) => `have ${limit} or fewer items`,
  ),
};

const notes = new Set([
  "description",
  "title",
  "default",
  "examples",
  "$schema",
  "$comment",
]);

/** The check a schema stands for. Throws a schema error if the schema says anything that would go unenforced. */
const checker = (schema: unknown): Check => {
  if (!isRecord(schema)) throw schemaError("a schema must be an object");
  const checks = Object.entries(schema)
    .filter(([keyword]) => !notes.has(keyword))
    .map(([keyword, given]) => {
      const make = Object.hasOwn(keywords, keyword)
        ? keywords[keyword]
        : undefined;
      if (!make)
        throw schemaError(
          `the keyword "${keyword}" is not one this enforces. Enforced keywords: ${Object.keys(keywords).join(", ")}. Validate extra constraints inside your tool runner or after parse().`,
        );
      return make(given, schema);
    });
  return (value, at) => checks.flatMap((check) => check(value, at));
};

/**
 * Returns `true` when `error` is a `SchemaError` (a malformed schema or an
 * unsupported JSON Schema assertion keyword).
 *
 * Always rethrow when `isSchemaError(error)` is `true` inside custom tool
 * runners or `Answer` callbacks—it indicates a bug in the tool/shape schema,
 * not bad model output, and should not be sent back as a `toolFailure()`.
 */
export const isSchemaError = (error: unknown): boolean =>
  typeof error === "object" &&
  error !== null &&
  "name" in error &&
  error.name === "SchemaError";

/**
 * Validates `value` against JSON Schema `schema` and returns it typed as
 * `Infer<S>`. Throws an `Error` listing all validation failures when `value`
 * does not match, or a `SchemaError` (`isSchemaError(error) === true`) if
 * `schema` itself uses an unsupported keyword.
 *
 * Enforced keywords: `type`, `properties`, `required`, `additionalProperties`,
 * `items`, `enum`, `const`, `anyOf`, `minLength`, `maxLength`, `minimum`,
 * `maximum`, `minItems`, `maxItems`. Annotation keywords (`description`,
 * `title`, `default`, `examples`, `$schema`, `$comment`) are ignored.
 * Validate other constraints (such as regex `pattern` or `format`) inside your
 * tool runner or after `parse()`.
 *
 * @example
 * ```ts
 * const schema = {
 *   type: "object",
 *   properties: { city: { type: "string" } },
 *   required: ["city"],
 * } as const;
 * const input = parse(schema, call.input); // { city: string }
 * ```
 */
export const parse = <const S extends object>(
  schema: S,
  value: unknown,
): Infer<S> => {
  const wrong = checker(schema)(value, "");
  if (wrong.length > 0) throw new Error(wrong.join("; "));
  // Checked just above: the one place the schema's type is taken on trust.
  return value as Infer<S>;
};

// ── JSON that is still being written ────────────────────────────────────────
//
// A tool call's input and an answer asked for in a shape both arrive as the
// text of a JSON document, a piece at a time. Until the last piece, that text
// is only the beginning of one, and JSON.parse has nothing to say of it.

const escapes = new Map([
  ['"', '"'],
  ["\\", "\\"],
  ["/", "/"],
  ["b", "\b"],
  ["f", "\f"],
  ["n", "\n"],
  ["r", "\r"],
  ["t", "\t"],
]);
// A number, and every beginning of one.
const numeral = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;
const numeralSoFar =
  /^-?(?:(?:0|[1-9]\d*)(?:\.(?:\d+(?:[eE][+-]?\d*)?)?|[eE][+-]?\d*)?)?$/;

/**
 * The value that the beginning of a JSON document holds so far: what can be
 * read of a tool call's input, or of an answer asked for in a shape, while it
 * is still being written. It is for showing. Nothing checks it against a
 * schema, and it may lack what the finished value must have, so it is
 * `unknown`; the finished text is still read with `JSON.parse` and `parse`.
 *
 * - A whole document reads exactly as `JSON.parse` reads it.
 * - A string still being written is there as far as it goes. Anything else
 *   unfinished is left out until it is whole: a property with no value yet, a
 *   number that may gain digits, half of `true`. With nothing to read yet,
 *   the value is `undefined`.
 * - It only grows. As text is added, strings get longer and objects and arrays
 *   gain entries; nothing already there changes or goes away. The one
 *   exception is a document that is a bare number, which is read as it stands.
 * - Text that no JSON document begins with throws a SyntaxError, as
 *   `JSON.parse` does.
 */
export const partial = (text: string): unknown => {
  let at = 0;
  const ended = () => at >= text.length;
  const wrong = (where = at) =>
    new SyntaxError(
      `not the beginning of JSON: unexpected ${JSON.stringify(text[where])} at ${where}`,
    );
  const space = () => {
    while (!ended() && " \t\n\r".includes(text[at]!)) at++;
  };

  // Where plain text in a string stops: its end, an escape, or what may not be in one.
  const stop = /["\\\u0000-\u001f]/g;
  // A string as far as it is written, and whether its closing quote was reached.
  const string = (): { said: string; whole: boolean } => {
    at++;
    let said = "";
    for (;;) {
      stop.lastIndex = at;
      const to = stop.exec(text)?.index ?? text.length;
      said += text.slice(at, to);
      at = to;
      if (ended()) return { said, whole: false };
      if (text[at] === '"') {
        at++;
        return { said, whole: true };
      }
      if (text[at] !== "\\") throw wrong();
      // An escape cut short says nothing yet.
      const escape = text[at + 1];
      if (escape === undefined) {
        at = text.length;
        return { said, whole: false };
      }
      if (escape === "u") {
        const hex = text.slice(at + 2, at + 6);
        if (!/^[0-9a-fA-F]*$/.test(hex)) throw wrong(at + 2);
        if (hex.length < 4) {
          at = text.length;
          return { said, whole: false };
        }
        said += String.fromCharCode(parseInt(hex, 16));
        at += 6;
        continue;
      }
      const meant = escapes.get(escape);
      if (meant === undefined) throw wrong(at + 1);
      said += meant;
      at += 2;
    }
  };

  // A number is whole once something follows it. The document itself may be a
  // number with nothing after it, and then it is read as it stands.
  const number = (root: boolean): number | undefined => {
    const from = at;
    while (!ended() && "-+.eE0123456789".includes(text[at]!)) at++;
    const seen = text.slice(from, at);
    if (!ended() || root) {
      if (numeral.test(seen)) return Number(seen);
      if (!ended()) throw wrong(from);
    }
    if (!numeralSoFar.test(seen)) throw wrong(from);
    return undefined;
  };

  const word = (name: string, value: unknown): unknown => {
    const seen = text.slice(at, at + name.length);
    if (!name.startsWith(seen)) throw wrong();
    at += seen.length;
    return seen === name ? value : undefined;
  };

  const array = (): unknown[] => {
    at++;
    const items: unknown[] = [];
    space();
    if (text[at] === "]") {
      at++;
      return items;
    }
    for (;;) {
      space();
      if (ended()) return items;
      const item = value(false);
      if (item !== undefined) items.push(item);
      space();
      if (ended()) return items;
      if (text[at] === "]") {
        at++;
        return items;
      }
      if (text[at] !== ",") throw wrong();
      at++;
    }
  };

  const object = (): object => {
    at++;
    const entries: [string, unknown][] = [];
    // As JSON.parse makes one: a name given twice keeps its place and its last value.
    const made = () => Object.fromEntries(entries);
    space();
    if (text[at] === "}") {
      at++;
      return made();
    }
    for (;;) {
      space();
      if (ended()) return made();
      if (text[at] !== '"') throw wrong();
      const name = string();
      if (!name.whole) return made();
      space();
      if (ended()) return made();
      if (text[at] !== ":") throw wrong();
      at++;
      space();
      if (ended()) return made();
      const held = value(false);
      if (held !== undefined) entries.push([name.said, held]);
      space();
      if (ended()) return made();
      if (text[at] === "}") {
        at++;
        return made();
      }
      if (text[at] !== ",") throw wrong();
      at++;
    }
  };

  // Called only where there is text left. What is left out comes back undefined.
  const value = (root: boolean): unknown => {
    const first = text[at]!;
    if (first === "{") return object();
    if (first === "[") return array();
    if (first === '"') return string().said;
    if (first === "t") return word("true", true);
    if (first === "f") return word("false", false);
    if (first === "n") return word("null", null);
    if (first === "-" || (first >= "0" && first <= "9")) return number(root);
    throw wrong();
  };

  space();
  if (ended()) return undefined;
  const read = value(true);
  space();
  if (!ended()) throw wrong();
  return read;
};

// ── For a provider's helper: a schema as one API takes it ──────────────────

// A copy with every value through `to`; the same list or record back if none changed.
const mapList = (
  list: readonly unknown[],
  to: (item: unknown) => unknown,
): readonly unknown[] => {
  const mapped = list.map(to);
  return mapped.every((item, i) => item === list[i]) ? list : mapped;
};
const mapRecord = (
  record: Record<string, unknown>,
  to: (value: unknown, key: string) => unknown,
): Record<string, unknown> => {
  const mapped = Object.entries(record).map(
    ([key, value]) => [key, to(value, key)] as const,
  );
  return mapped.every(([key, value]) => value === record[key])
    ? record
    : Object.fromEntries(mapped);
};

/**
 * A copy of the schema in which every schema inside it, innermost first, has
 * been through `fit`: each property's, an array's items, each alternative of
 * an `anyOf`, and last the schema itself. Where `fit` gives back the schema it
 * was handed, nothing is copied, and a schema that needs no change is returned
 * as is.
 *
 * `at` is where the value a schema describes sits: "" for the whole of it,
 * `a.b` for a property, `a[]` for an array's items. An alternative sits where
 * its `anyOf` does.
 *
 * `fit` may loosen or tighten what a schema accepts. It must not give back one
 * whose values would have to be rewritten to fit the original; it throws
 * instead. It must give the same output for the same schema every time.
 *
 * This is for a helper a caller applies before a provider, and not for what
 * makes a provider's request: a provider sends a schema as it was written.
 */
export const fitSchema = (
  schema: object,
  fit: (schema: Record<string, unknown>, at: string) => object,
): object => {
  const inside = (child: unknown, at: string): unknown =>
    isRecord(child) ? fitted(child, at) : child;
  const fitted = (node: Record<string, unknown>, at: string): object => {
    const { properties, items, anyOf } = node;
    const inner: Record<string, unknown> = {
      ...(isRecord(properties) && {
        properties: mapRecord(properties, (child, key) =>
          inside(child, within(at, key)),
        ),
      }),
      ...(isRecord(items) && { items: inside(items, `${at}[]`) }),
      ...(Array.isArray(anyOf) && {
        anyOf: mapList(anyOf, (child) => inside(child, at)),
      }),
    };
    const unchanged = Object.keys(inner).every(
      (keyword) => inner[keyword] === node[keyword],
    );
    return fit(unchanged ? node : { ...node, ...inner }, at);
  };
  return isRecord(schema) ? fitted(schema, "") : schema;
};
