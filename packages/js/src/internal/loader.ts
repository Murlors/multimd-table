/** Initialize the shared WASM instance at module load so parse, scan, and stringify calls stay synchronous. */
export async function loadWasm(url: URL): Promise<WebAssembly.Instance> {
  if (url.protocol === "file:") {
    const { readFile } = await import("node:fs/promises");
    return (await WebAssembly.instantiate(await readFile(url))).instance;
  }
  // Bundlers may inline the asset as a data URL; decode directly so CSP does not block it as a network fetch.
  if (url.protocol === "data:") {
    const comma = url.href.indexOf(",");
    if (comma < 0 || !url.href.slice(0, comma).endsWith(";base64"))
      throw new TypeError("Expected a Base64 WebAssembly data URL");
    const binary = atob(url.href.slice(comma + 1));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return (await WebAssembly.instantiate(bytes)).instance;
  }
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Unable to load WebAssembly (${response.status})`);
  // Static hosts may lack the WASM MIME type; use streaming compilation only when the MIME matches, without swallowing compile errors.
  return (
    response.headers.get("content-type") === "application/wasm"
      ? await WebAssembly.instantiateStreaming(response)
      : await WebAssembly.instantiate(await response.arrayBuffer())
  ).instance;
}
