// The beta application answer contract (docs/HOMEPAGE.md §7 "Answer
// contract", enforced server-side by apps/api/src/routes/beta.ts's zod
// schema). Shared by /beta (which sends it) and /admin/beta (which displays
// it) so the enum keys and their human labels never drift apart.

export type Platform = "youtube" | "shorts" | "tiktok" | "reels" | "facebook" | "other";
export type Size = "idea" | "lt1k" | "1k_10k" | "10k_100k" | "100k_plus";
export type Method = "by_hand" | "editor" | "ai_tool" | "not_started";
export type Genre =
  | "action"
  | "power_fantasy"
  | "murim"
  | "romance"
  | "drama"
  | "horror"
  | "comedy"
  | "isekai"
  | "other";
export type Volume = "1_5" | "5_20" | "20_50" | "50_plus";
export type Lang = "en" | "hi" | "both" | "other";
export type Os = "windows" | "macos" | "linux" | "unsure";
export type Status = "pending" | "invited" | "declined";

export type Answers = {
  name: string;
  platforms: Platform[];
  link?: string;
  size: Size;
  method: Method;
  genres: Genre[];
  volume: Volume;
  lang: Lang;
  langOther?: string;
  os: Os;
  notes?: string;
};

type Option<T extends string> = { value: T; label: string };

export const PLATFORM_OPTIONS: Option<Platform>[] = [
  { value: "youtube", label: "YouTube" },
  { value: "shorts", label: "YouTube Shorts" },
  { value: "tiktok", label: "TikTok" },
  { value: "reels", label: "Instagram Reels" },
  { value: "facebook", label: "Facebook" },
  { value: "other", label: "Somewhere else" },
];

export const SIZE_OPTIONS: Option<Size>[] = [
  { value: "idea", label: "Just an idea for now" },
  { value: "lt1k", label: "Under 1k subscribers" },
  { value: "1k_10k", label: "1k to 10k" },
  { value: "10k_100k", label: "10k to 100k" },
  { value: "100k_plus", label: "100k or more (hi, big shot)" },
];

export const METHOD_OPTIONS: Option<Method>[] = [
  { value: "by_hand", label: "By hand: ChatGPT, a voice app and CapCut" },
  { value: "editor", label: "I pay an editor" },
  { value: "ai_tool", label: "An AI tool like MagaRecap, RecapManga or FluxNote" },
  { value: "not_started", label: "I haven't started yet" },
];

export const GENRE_OPTIONS: Option<Genre>[] = [
  { value: "action", label: "Action" },
  { value: "power_fantasy", label: "Power fantasy and levelling" },
  { value: "murim", label: "Murim and martial arts" },
  { value: "romance", label: "Romance" },
  { value: "drama", label: "Drama" },
  { value: "horror", label: "Horror and thriller" },
  { value: "comedy", label: "Comedy" },
  { value: "isekai", label: "Isekai" },
  { value: "other", label: "Something else" },
];

export const VOLUME_OPTIONS: Option<Volume>[] = [
  { value: "1_5", label: "1 to 5, nice and steady" },
  { value: "5_20", label: "5 to 20" },
  { value: "20_50", label: "20 to 50" },
  { value: "50_plus", label: "Go wild: 50 or more" },
];

export const LANG_OPTIONS: Option<Lang>[] = [
  { value: "en", label: "English" },
  { value: "hi", label: "Hindi" },
  { value: "both", label: "Both" },
  { value: "other", label: "Something else" },
];

export const OS_OPTIONS: Option<Os>[] = [
  { value: "windows", label: "Windows" },
  { value: "macos", label: "macOS" },
  { value: "linux", label: "Linux" },
  { value: "unsure", label: "Not sure yet" },
];

export const STATUS_LABELS: Record<Status, string> = {
  pending: "Pending",
  invited: "Invited",
  declined: "Declined",
};

function labelOf<T extends string>(options: Option<T>[], value: T): string {
  return options.find((o) => o.value === value)?.label ?? value;
}

export const platformLabel = (v: Platform) => labelOf(PLATFORM_OPTIONS, v);
export const sizeLabel = (v: Size) => labelOf(SIZE_OPTIONS, v);
export const methodLabel = (v: Method) => labelOf(METHOD_OPTIONS, v);
export const genreLabel = (v: Genre) => labelOf(GENRE_OPTIONS, v);
export const volumeLabel = (v: Volume) => labelOf(VOLUME_OPTIONS, v);
export const langLabel = (v: Lang) => labelOf(LANG_OPTIONS, v);
export const osLabel = (v: Os) => labelOf(OS_OPTIONS, v);
