// The desktop release feed (infra/cloudflare.tf `narator-releases`, published by .github/workflows/build.yml).
// The stable names always point at the newest build; latest.yml says which version that is.
export const RELEASE_FEED = "https://narrator-dl.dineshwar.me/stable";

export async function latestVersion(): Promise<string | null> {
  try {
    const res = await fetch(`${RELEASE_FEED}/latest.yml`, { next: { revalidate: 300 } });
    if (!res.ok) return null;
    return (await res.text()).match(/^version:\s*(\S+)/m)?.[1] ?? null;
  } catch {
    // Feed unreachable: the page still works, just without the version line.
    return null;
  }
}
