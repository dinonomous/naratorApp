import { test, expect } from "@playwright/test";
import { GUIDES } from "../lib/guides";

// Crawlers and agents read these files; a broken one fails silently in the browser.
test("robots, sitemap and llms.txt list the public pages", async ({ request }) => {
  const robots = await (await request.get("/robots.txt")).text();
  expect(robots).toContain("Disallow: /account");
  expect(robots).toContain("User-Agent: OAI-SearchBot");
  expect(robots).toContain("Sitemap: https://narrator.dineshwar.me/sitemap.xml");

  const sitemap = await (await request.get("/sitemap.xml")).text();
  const llms = await (await request.get("/llms.txt")).text();
  for (const g of GUIDES) {
    expect(sitemap).toContain(`https://narrator.dineshwar.me/guides/${g.slug}`);
    expect(llms).toContain(`(https://narrator.dineshwar.me/guides/${g.slug})`);
  }
  expect((await request.get("/llms-full.txt")).ok()).toBe(true);
  expect((await request.get("/opengraph-image")).headers()["content-type"]).toBe("image/png");
});

test("homepage has JSON-LD and a canonical; private pages are noindex", async ({ page }) => {
  await page.goto("/");
  const ld = JSON.parse((await page.locator('script[type="application/ld+json"]').first().textContent()) ?? "{}");
  expect(ld["@graph"].map((n: { "@type": string }) => n["@type"])).toEqual(["SoftwareApplication", "Organization", "FAQPage"]);
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute("href", "https://narrator.dineshwar.me");

  await page.goto("/sign-in");
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", "noindex, nofollow");
});

test("every guide opens with its answer", async ({ page }) => {
  for (const g of GUIDES) {
    await page.goto(`/guides/${g.slug}`);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(g.title);
    await expect(page.getByText(g.answer)).toBeVisible();
  }
});
