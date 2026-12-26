import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";

// Beschrijvingen en opmerkingen zijn Markdown van mensen en van geïmporteerde systemen. Deze tracker
// bevat beveiligingsbevindingen, dus de weergave is bewust krap:
// - geen ruwe HTML (react-markdown laat die weg; er is geen rehype-raw),
// - `javascript:`-links worden door de standaard urlTransform van react-markdown geweigerd,
// - afbeeldingen worden links: een extern plaatje wordt geladen zodra iemand het issue
//   opent en verklapt dan wie wanneer keek. Wie het wil zien, klikt.
// - externe links openen met noopener en zonder referrer.

const components: Components = {
  a: ({ href, children }) => (
    <a href={href} target="_blank" rel="noopener noreferrer nofollow">
      {children}
    </a>
  ),
  img: ({ src, alt }) =>
    typeof src === "string" ? (
      <a href={src} target="_blank" rel="noopener noreferrer nofollow">
        [afbeelding{alt ? `: ${alt}` : ""}]
      </a>
    ) : null,
};

export function Markdown({ children }: { children: string }) {
  return (
    <div className="markdown">
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>
        {children}
      </ReactMarkdown>
    </div>
  );
}
