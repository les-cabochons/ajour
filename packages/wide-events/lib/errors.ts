/**
 * Whether a thrown value is an error of any realm, such as one made in a VM
 * context, where `instanceof Error` is false.
 */
export function isError(value: unknown): value is Error {
  return (
    value instanceof Error ||
    Object.prototype.toString.call(value) === "[object Error]"
  );
}

/**
 * The libraries whose production builds replace an error's message with a
 * fixed sentence and a number, by the words that start that sentence.
 */
const LIBRARY_ERRORS = {
  "Minified React error": "react",
  "Base UI error": "base-ui",
} as const;

const LIBRARY_ERROR = new RegExp(
  `^(${Object.keys(LIBRARY_ERRORS).join("|")}) #(\\d+);`,
);

/**
 * What a thrown value is, without what it says: its type name and its code,
 * such as a Node error's `ENOENT`. Safe for any event: it holds no content.
 *
 * An error with no code of its own that React or Base UI threw in production
 * gets the library's number as its code, such as `base-ui#31`: its message
 * is the library's fixed sentence, which is read up to the number only.
 */
export function errorIdentity(error: unknown): { type: string; code?: string } {
  const type = isError(error)
    ? error.name
    : error === null
      ? "null"
      : typeof error;
  const code = (error as { code?: unknown } | null | undefined)?.code;
  if (typeof code === "string") return { type, code };
  const library = isError(error) ? LIBRARY_ERROR.exec(error.message) : null;
  if (library) {
    const prefix = library[1] as keyof typeof LIBRARY_ERRORS;
    return { type, code: `${LIBRARY_ERRORS[prefix]}#${library[2]}` };
  }
  return { type };
}
