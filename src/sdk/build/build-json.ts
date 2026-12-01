// Native JSON bytes and syntax errors are part of the CLI's existing output.
// Source manifests, packages and declarations still use their strict codecs.
export const parseJson = (text: string) => JSON.parse(text);
export const jsonText = (value: unknown, replacer?: null, space?: number) =>
  JSON.stringify(value, replacer, space);
