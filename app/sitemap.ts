import type { MetadataRoute } from "next";
import { guides } from "@/lib/guides";
import { siteUrl } from "@/lib/site";

export default function sitemap(): MetadataRoute.Sitemap {
  const paths = ["/", "/how-it-works", "/examples", ...guides.map(({ slug }) => `/${slug}`)];
  return paths.map(path => ({ url: siteUrl + path }));
}
