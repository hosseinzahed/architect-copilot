# Vendored browser libraries

Used only by the canvas page (`web/`). Copied unmodified from npm; run `npm audit` against these
versions before upgrading.

| File | Package | Version | License |
|---|---|---|---|
| `marked.umd.js` | [marked](https://github.com/markedjs/marked) | 18.4.2 | MIT (`LICENSE-marked.txt`) |
| `purify.min.js` | [DOMPurify](https://github.com/cure53/DOMPurify) | 3.5.1 | MPL-2.0 or Apache-2.0 (`LICENSE-dompurify.txt`) |
| `mermaid.min.js` | [mermaid](https://github.com/mermaid-js/mermaid) | 13.0.0 | MIT (`LICENSE-mermaid.txt`; third-party notices at the top of the file) |

Markdown is rendered with marked and sanitized with DOMPurify before insertion. Mermaid runs with
`securityLevel: "strict"`.
