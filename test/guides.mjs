import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { guides } from "../lib/guides.ts";

// Inspect the static build without running client scripts, as a crawler would see it.
const built = name => readFile(`.next/server/app/${name}`, "utf8");

test("the sitemap and HTML links expose every public guide and exclude private routes", async () => {
  const sitemap = await built("sitemap.xml.body");
  const urls = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map(match => new URL(match[1]));
  const paths = ["/", "/how-it-works", "/examples", ...guides.map(guide => "/" + guide.slug)];
  assert.deepEqual(urls.map(url => url.pathname).sort(), paths.sort());
  const index = await built("examples.html");
  for (const file of ["index.html", "how-it-works.html"]) {
    assert.match(await built(file), /href="\/examples"/);
  }

  const titles = new Set();
  const descriptions = new Set();
  for (const url of urls) {
    const path = url.pathname;
    const html = await built((path === "/" ? "index" : path.slice(1)) + ".html");
    assert.equal(new URL(html.match(/<link rel="canonical" href="([^"]+)"/)[1]).href, url.href);
    assert.match(html, /<meta name="robots" content="index, follow"/);
    assert.equal(html.match(/<h1\b/g)?.length, 1, path);
    titles.add(html.match(/<title>([^<]+)<\/title>/)[1]);
    descriptions.add(html.match(/<meta name="description" content="([^"]+)"/)[1]);
    if (path !== "/examples") assert.ok(index.includes(`href="${path}"`), path);
  }
  assert.equal(titles.size, paths.length);
  assert.equal(descriptions.size, paths.length);
  assert.match(await built("join.html"), /name="robots" content="noindex/);
  assert.match(await built("robots.txt.body"), /Disallow: \/api\//);
});

test("related guides exist and do not point back to themselves", () => {
  const slugs = new Set(guides.map(guide => guide.slug));
  assert.equal(slugs.size, guides.length);
  for (const guide of guides) {
    for (const slug of guide.related) {
      assert.ok(slugs.has(slug), slug);
      assert.notEqual(slug, guide.slug);
    }
  }
});
