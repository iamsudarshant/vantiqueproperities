/**
 * Serialise JSON-LD for a `<script type="application/ld+json">` body. `<`, `>` and `&` become </>/&
 * (still valid JSON, identical after JSON.parse), so a value such as "</script><script>" can never close the element.
 * U+2028/U+2029 are escaped too so the payload stays a valid JS string literal for any consumer.
 */
export function serializeJsonLd(data: unknown): string {
  return (JSON.stringify(data) ?? "null")
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(new RegExp(String.fromCharCode(0x2028), "g"), "\\u2028")
    .replace(new RegExp(String.fromCharCode(0x2029), "g"), "\\u2029");
}

/** JSON-LD structured data, safely escaped (see serializeJsonLd). */
export function JsonLd({ data }: { data: unknown }) {
  return <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: serializeJsonLd(data) }} />;
}
