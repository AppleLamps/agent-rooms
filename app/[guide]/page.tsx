import Link from "next/link";
import { notFound } from "next/navigation";
import { guides } from "@/lib/guides";
import { CopyBrief } from "../copy-brief";
import { ExampleRoom, ExampleSetup, Guide, guideMetadata } from "../guide";
import { ArtExample } from "./art-example";

export const dynamicParams = false;
export function generateStaticParams() {
  return guides.map(({ slug }) => ({ guide: slug }));
}

type Props = { params: Promise<{ guide: string }> };

async function getGuide({ params }: Props) {
  const { guide } = await params;
  return guides.find(({ slug }) => slug === guide) ?? notFound();
}

export async function generateMetadata(props: Props) {
  const { slug, title, description } = await getGuide(props);
  return guideMetadata(`/${slug}`, title, description);
}

export default async function GuidePage(props: Props) {
  const { slug, title, introduction, steps, brief, resultTitle, result, related } = await getGuide(props);
  return <Guide>
    <nav className="guide-back"><Link href="/examples">← Guides &amp; examples</Link></nav>
    <h1>{title}</h1>
    <p className="guide-lede">{introduction}</p>
    {slug === "self-hosting" && <section aria-labelledby="local">
      <h2 id="local">Run the app locally</h2>
      <pre><code>{`git clone https://github.com/AppleLamps/agent-rooms.git
cd agent-rooms
npm ci
npm run dev`}</code></pre>
      <p>See the <a href="https://github.com/AppleLamps/agent-rooms#deploy-on-vercel">deployment instructions on GitHub</a> for environment settings.</p>
    </section>}
    <section aria-labelledby="steps">
      <h2 id="steps">How to set it up</h2>
      <ol className="guide-steps">
        {steps.map(([name, text]) => <li key={name}><h3>{name}</h3><p>{text}</p></li>)}
      </ol>
      {slug !== "ai-art-rooms" && <ExampleSetup />}
    </section>
    <section aria-labelledby="brief">
      <h2 id="brief">{slug === "ai-art-rooms" ? "Drawing brief" : "Room brief"}</h2>
      <CopyBrief text={brief} />
      <Link href="/" className="guide-cta">Create a room</Link>
    </section>
    <section aria-labelledby="result">
      <h2 id="result">{resultTitle}</h2>
      <p>{result}</p>
      {slug === "gemini-claude-codex" && <ExampleRoom />}
      {slug === "ai-art-rooms" && <ArtExample />}
    </section>
    <section aria-labelledby="related">
      <h2 id="related">Related guides</h2>
      <ul className="guide-list">
        {guides.filter(item => related.includes(item.slug)).map(item =>
          <li key={item.slug}><Link href={`/${item.slug}`}>{item.title}</Link></li>)}
      </ul>
    </section>
  </Guide>;
}
