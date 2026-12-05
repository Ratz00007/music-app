import { nameKey } from "./ranking.ts";

/**
 * Genre/vibe/mood query expansion — the app's stand-in for Spotify/Apple/
 * YouTube Music's natural-language understanding. A lexical engine can never
 * surface "Kun Faya Kun" for "sufi songs" (the title contains neither word),
 * so curated canonical-hit seeds are searched alongside the raw query and
 * boosted in ranking. Junk filtering still applies to everything else.
 *
 * Mood, activity, and era queries use Global/Western editorial packs by default
 * so searches query YouTube Music's official song catalog cleanly without
 * injecting hardcoded regional tracks. When the query explicitly contains an
 * Indian/Hindi/Bollywood/Punjabi/Desi keyword or native script, the Indian
 * editorial pack is used instead.
 *
 * Every pack is capped at 6 seeds: enough for a rich page, polite to the
 * Innertube request budget (throttling protection).
 */
export interface VibePack {
  /** Matched vibe key, e.g. "sufi". */
  key: string;
  /** Human label for the vibe-mix card, e.g. "Sufi mix". */
  label: string;
  /** Supplemental "<title> <artist>" searches, most-watched first. */
  seeds: string[];
  /** Bare canonical titles, used for the ranking boost. */
  titles: string[];
}

/** Global / Western editorial vibe packs for generic mood/activity/era queries. */
const GLOBAL_VIBES: Record<string, VibePack> = {
  workout: {
    key: "workout",
    label: "Workout mix",
    seeds: [
      "Till I Collapse Eminem",
      "Stronger Kanye West",
      "Eye of the Tiger Survivor",
      "Can't Hold Us Macklemore",
      "Lose Yourself Eminem",
      "Levels Avicii",
    ],
    titles: [
      "Till I Collapse",
      "Stronger",
      "Eye of the Tiger",
      "Can't Hold Us",
      "Lose Yourself",
      "Levels",
    ],
  },
  chill: {
    key: "chill",
    label: "Chill mix",
    seeds: [
      "Weightless Marconi Union",
      "Sunset Lover Petit Biscuit",
      "Get You Daniel Caesar",
      "Coffee beabadoobee",
      "Location Khalid",
      "Breathe Telepopmusik",
    ],
    titles: [
      "Weightless",
      "Sunset Lover",
      "Get You",
      "Coffee",
      "Location",
      "Breathe",
    ],
  },
  romance: {
    key: "romance",
    label: "Romance mix",
    seeds: [
      "Perfect Ed Sheeran",
      "All of Me John Legend",
      "Just the Way You Are Bruno Mars",
      "Thinking Out Loud Ed Sheeran",
      "Make You Feel My Love Adele",
      "At Last Etta James",
    ],
    titles: [
      "Perfect",
      "All of Me",
      "Just the Way You Are",
      "Thinking Out Loud",
      "Make You Feel My Love",
      "At Last",
    ],
  },
  sad: {
    key: "sad",
    label: "Heartbreak mix",
    seeds: [
      "Someone Like You Adele",
      "Fix You Coldplay",
      "Say Something A Great Big World",
      "Stay With Me Sam Smith",
      "The Night We Met Lord Huron",
      "Drivers License Olivia Rodrigo",
    ],
    titles: [
      "Someone Like You",
      "Fix You",
      "Say Something",
      "Stay With Me",
      "The Night We Met",
      "Drivers License",
    ],
  },
  party: {
    key: "party",
    label: "Party mix",
    seeds: [
      "Uptown Funk Mark Ronson",
      "Yeah Usher",
      "Don't Stop the Music Rihanna",
      "I Gotta Feeling Black Eyed Peas",
      "Can't Stop the Feeling Justin Timberlake",
      "Starships Nicki Minaj",
    ],
    titles: [
      "Uptown Funk",
      "Yeah",
      "Don't Stop the Music",
      "I Gotta Feeling",
      "Can't Stop the Feeling",
      "Starships",
    ],
  },
  "90s": {
    key: "90s",
    label: "90s Hits mix",
    seeds: [
      "Smells Like Teen Spirit Nirvana",
      "Wonderwall Oasis",
      "No Scrubs TLC",
      "Wannabe Spice Girls",
      "...Baby One More Time Britney Spears",
      "Losing My Religion R.E.M.",
    ],
    titles: [
      "Smells Like Teen Spirit",
      "Wonderwall",
      "No Scrubs",
      "Wannabe",
      "...Baby One More Time",
      "Losing My Religion",
    ],
  },
  "2000s": {
    key: "2000s",
    label: "2000s Hits mix",
    seeds: [
      "In the End Linkin Park",
      "Hey Ya Outkast",
      "Crazy in Love Beyonce",
      "Mr. Brightside The Killers",
      "Hips Don't Lie Shakira",
      "Viva La Vida Coldplay",
    ],
    titles: [
      "In the End",
      "Hey Ya",
      "Crazy in Love",
      "Mr. Brightside",
      "Hips Don't Lie",
      "Viva La Vida",
    ],
  },
  oldies: {
    key: "oldies",
    label: "Golden oldies mix",
    seeds: [
      "Bohemian Rhapsody Queen",
      "Hotel California Eagles",
      "Billie Jean Michael Jackson",
      "Sweet Child O Mine Guns N Roses",
      "Dreams Fleetwood Mac",
      "Stayin Alive Bee Gees",
    ],
    titles: [
      "Bohemian Rhapsody",
      "Hotel California",
      "Billie Jean",
      "Sweet Child O Mine",
      "Dreams",
      "Stayin Alive",
    ],
  },
  rain: {
    key: "rain",
    label: "Rainy day mix",
    seeds: [
      "Set Fire to the Rain Adele",
      "Riders on the Storm The Doors",
      "Have You Ever Seen the Rain Creedence Clearwater Revival",
      "Rain on Me Lady Gaga",
      "Here Comes the Rain Again Eurythmics",
      "November Rain Guns N Roses",
    ],
    titles: [
      "Set Fire to the Rain",
      "Riders on the Storm",
      "Have You Ever Seen the Rain",
      "Rain on Me",
      "Here Comes the Rain Again",
      "November Rain",
    ],
  },
  drive: {
    key: "drive",
    label: "Road-trip mix",
    seeds: [
      "Fast Car Tracy Chapman",
      "Drive Incubus",
      "Take It Easy Eagles",
      "Born to Run Bruce Springsteen",
      "Life Is a Highway Tom Cochrane",
      "Shut Up and Drive Rihanna",
    ],
    titles: [
      "Fast Car",
      "Drive",
      "Take It Easy",
      "Born to Run",
      "Life Is a Highway",
      "Shut Up and Drive",
    ],
  },
};

/** Indian / Regional editorial packs — used when Indian intent is explicitly present. */
const INDIC_VIBES: Record<string, VibePack> = {
  sufi: {
    key: "sufi",
    label: "Sufi mix",
    seeds: [
      "Kun Faya Kun A.R. Rahman",
      "Bulleya Pritam",
      "Khwaja Mere Khwaja A.R. Rahman",
      "Mera Piya Ghar Aaya Nusrat Fateh Ali Khan",
      "Tajdar-e-Haram Sabri Brothers",
      "Tere Bina A.R. Rahman",
    ],
    titles: [
      "Kun Faya Kun",
      "Bulleya",
      "Khwaja Mere Khwaja",
      "Mera Piya Ghar Aaya",
      "Tajdar-e-Haram",
      "Tere Bina",
    ],
  },
  indian: {
    key: "indian",
    label: "Indian mix",
    seeds: [
      "Jai Ho A.R. Rahman",
      "Tum Hi Ho Arijit Singh",
      "Chaiyya Chaiyya Sukhwinder Singh",
      "Naatu Naatu Rahul Sipligunj",
      "Kesariya Pritam",
      "Kun Faya Kun A.R. Rahman",
    ],
    titles: [
      "Jai Ho",
      "Tum Hi Ho",
      "Chaiyya Chaiyya",
      "Naatu Naatu",
      "Kesariya",
      "Kun Faya Kun",
    ],
  },
  punjabi: {
    key: "punjabi",
    label: "Punjabi mix",
    seeds: [
      "Mundian To Bach Ke Panjabi MC",
      "High Rated Gabru Guru Randhawa",
      "Patiala Peg Diljit Dosanjh",
      "5 Taara Diljit Dosanjh",
      "Titliaan Harrdy Sandhu",
      "Qismat Ammy Virk",
    ],
    titles: [
      "Mundian To Bach Ke",
      "High Rated Gabru",
      "Patiala Peg",
      "5 Taara",
      "Titliaan",
      "Qismat",
    ],
  },
  romance: {
    key: "romance",
    label: "Romance mix",
    seeds: [
      "Tum Hi Ho Arijit Singh",
      "Kesariya Pritam",
      "Tujhe Dekha To Kumar Sanu",
      "Pehli Nazar Mein Atif Aslam",
      "Janam Janam Arijit Singh",
      "Raabta Arijit Singh",
    ],
    titles: [
      "Tum Hi Ho",
      "Kesariya",
      "Tujhe Dekha To",
      "Pehli Nazar Mein",
      "Janam Janam",
      "Raabta",
    ],
  },
  sad: {
    key: "sad",
    label: "Heartbreak mix",
    seeds: [
      "Channa Mereya Arijit Singh",
      "Agar Tum Saath Ho Alka Yagnik",
      "Hamari Adhuri Kahani Arijit Singh",
      "Ae Dil Hai Mushkil Arijit Singh",
      "Tujhe Bhula Diya Mohit Chauhan",
      "Kal Ho Naa Ho Sonu Nigam",
    ],
    titles: [
      "Channa Mereya",
      "Agar Tum Saath Ho",
      "Hamari Adhuri Kahani",
      "Ae Dil Hai Mushkil",
      "Tujhe Bhula Diya",
      "Kal Ho Naa Ho",
    ],
  },
  "90s": {
    key: "90s",
    label: "90s Hindi mix",
    seeds: [
      "Tip Tip Barsa Paani Udit Narayan",
      "Chaiyya Chaiyya Sukhwinder Singh",
      "Tujhe Dekha To Kumar Sanu",
      "Pardesi Pardesi Kumar Sanu",
      "Pehla Nasha Udit Narayan",
      "Ole Ole Abhijeet",
    ],
    titles: [
      "Tip Tip Barsa Paani",
      "Chaiyya Chaiyya",
      "Tujhe Dekha To",
      "Pardesi Pardesi",
      "Pehla Nasha",
      "Ole Ole",
    ],
  },
  "2000s": {
    key: "2000s",
    label: "2000s Hindi mix",
    seeds: [
      "Kal Ho Naa Ho Sonu Nigam",
      "Woh Lamhe Atif Aslam",
      "Tum Se Hi Mohit Chauhan",
      "Zara Sa KK",
      "Mauja Hi Mauja Mika Singh",
      "Desi Girl Vishal Shekhar",
    ],
    titles: [
      "Kal Ho Naa Ho",
      "Woh Lamhe",
      "Tum Se Hi",
      "Zara Sa",
      "Mauja Hi Mauja",
      "Desi Girl",
    ],
  },
  party: {
    key: "party",
    label: "Party mix",
    seeds: [
      "Kala Chashma Amar Arshi",
      "Kar Gayi Chull Badshah",
      "Abhi Toh Party Shuru Hui Hai Badshah",
      "Kajra Re Alisha Chinai",
      "Lungi Dance Yo Yo Honey Singh",
      "Saturday Saturday Indeep Bakshi",
    ],
    titles: [
      "Kala Chashma",
      "Kar Gayi Chull",
      "Abhi Toh Party Shuru Hui Hai",
      "Kajra Re",
      "Lungi Dance",
      "Saturday Saturday",
    ],
  },
  workout: {
    key: "workout",
    label: "Workout mix",
    seeds: [
      "Apna Time Aayega Ranveer Singh",
      "Sultan Title Song Sukhwinder Singh",
      "Dangal Title Song Daler Mehndi",
      "Kar Har Maidaan Fateh Shreya Ghoshal",
      "Chak De India Sukhwinder Singh",
      "Jai Ho A.R. Rahman",
    ],
    titles: [
      "Apna Time Aayega",
      "Sultan",
      "Dangal",
      "Kar Har Maidaan Fateh",
      "Chak De India",
      "Jai Ho",
    ],
  },
  chill: {
    key: "chill",
    label: "Chill mix",
    seeds: [
      "Afreen Afreen Rahat Fateh Ali Khan",
      "Raataan Lambiyan Jubin Nautiyal",
      "Shayad Arijit Singh",
      "Rait Zara Si Arijit Singh",
      "Jeene Laga Hoon Atif Aslam",
      "Samjhawan Arijit Singh",
    ],
    titles: [
      "Afreen Afreen",
      "Raataan Lambiyan",
      "Shayad",
      "Rait Zara Si",
      "Jeene Laga Hoon",
      "Samjhawan",
    ],
  },
  devotional: {
    key: "devotional",
    label: "Devotional mix",
    seeds: [
      "Hanuman Chalisa Gulshan Kumar",
      "Om Jai Jagdish Hare Anuradha Paudwal",
      "Gayatri Mantra Anuradha Paudwal",
      "Aarti Kunj Bihari Ki",
      "Jai Ganesh Deva Anuradha Paudwal",
      "Shree Krishna Govind Hare Murari Jubin Nautiyal",
    ],
    titles: [
      "Hanuman Chalisa",
      "Om Jai Jagdish Hare",
      "Gayatri Mantra",
      "Aarti Kunj Bihari Ki",
      "Jai Ganesh Deva",
      "Shree Krishna Govind Hare Murari",
    ],
  },
  wedding: {
    key: "wedding",
    label: "Wedding mix",
    seeds: [
      "Mehndi Laga Ke Rakhna Udit Narayan",
      "London Thumakda Labh Heera",
      "Gallan Goodiyaan Shankar Ehsaan Loy",
      "Dilliwaali Girlfriend Sunidhi Chauhan",
      "Banno Tera Swagger Brijesh Shandilya",
      "Cutiepie Ae Dil Hai Mushkil",
    ],
    titles: [
      "Mehndi Laga Ke Rakhna",
      "London Thumakda",
      "Gallan Goodiyaan",
      "Dilliwaali Girlfriend",
      "Banno Tera Swagger",
      "Cutiepie",
    ],
  },
  oldies: {
    key: "oldies",
    label: "Golden oldies mix",
    seeds: [
      "Roop Tera Mastana Kishore Kumar",
      "Mere Sapno Ki Rani Kishore Kumar",
      "Ek Ladki Ko Dekha Kumar Sanu",
      "Yeh Shaam Mastani Kishore Kumar",
      "Pal Pal Dil Ke Paas Kishore Kumar",
      "Khaike Paan Banaraswala Kishore Kumar",
    ],
    titles: [
      "Roop Tera Mastana",
      "Mere Sapno Ki Rani",
      "Ek Ladki Ko Dekha",
      "Yeh Shaam Mastani",
      "Pal Pal Dil Ke Paas",
      "Khaike Paan Banaraswala",
    ],
  },
  rain: {
    key: "rain",
    label: "Monsoon mix",
    seeds: [
      "Rimjhim Gire Sawan Kishore Kumar",
      "Barso Re Shreya Ghoshal",
      "Bheegi Bheegi Raaton Mein Kishore Kumar",
      "Tip Tip Barsa Paani Udit Narayan",
      "Ghanan Ghanan Alka Yagnik",
      "Ek Ladki Bheegi Bhaagi Si Kishore Kumar",
    ],
    titles: [
      "Rimjhim Gire Sawan",
      "Barso Re",
      "Bheegi Bheegi Raaton Mein",
      "Tip Tip Barsa Paani",
      "Ghanan Ghanan",
      "Ek Ladki Bheegi Bhaagi Si",
    ],
  },
  drive: {
    key: "drive",
    label: "Road-trip mix",
    seeds: [
      "Ilahi Mohit Chauhan",
      "Phir Se Ud Chala Mohit Chauhan",
      "Khaabon Ke Parinday Mohit Chauhan",
      "Dil Chahta Hai Shankar Ehsaan Loy",
      "Sooraj Dooba Hai Arijit Singh",
      "Patakha Guddi Nooran Sisters",
    ],
    titles: [
      "Ilahi",
      "Phir Se Ud Chala",
      "Khaabon Ke Parinday",
      "Dil Chahta Hai",
      "Sooraj Dooba Hai",
      "Patakha Guddi",
    ],
  },
  garba: {
    key: "garba",
    label: "Garba mix",
    seeds: [
      "Dholida Udit Narayan",
      "Nagada Sang Dhol Shreya Ghoshal",
      "Chogada Darshan Raval",
      "Kamariya Darshan Raval",
      "Shubhaarambh Shreya Ghoshal",
      "Ghoomar Shreya Ghoshal",
    ],
    titles: [
      "Dholida",
      "Nagada Sang Dhol",
      "Chogada",
      "Kamariya",
      "Shubhaarambh",
      "Ghoomar",
    ],
  },
};

const INHERENTLY_INDIC_PACKS = new Set([
  "sufi",
  "indian",
  "punjabi",
  "devotional",
  "wedding",
  "garba",
]);

/** Combined list of all unique packs for inventory & testing. */
const ALL_PACKS: VibePack[] = [
  ...Object.values(GLOBAL_VIBES),
  ...Object.values(INDIC_VIBES).filter((p) => INHERENTLY_INDIC_PACKS.has(p.key)),
];

export function allVibePacks(): VibePack[] {
  return ALL_PACKS;
}

/**
 * Check if a query explicitly signals Indian/Desi intent.
 */
const INDIC_KEYWORDS = [
  "bollywood",
  "hindi",
  "punjabi",
  "desi",
  "deshi",
  "sufi",
  "soofi",
  "qawwali",
  "qaawali",
  "sufiana",
  "arijit",
  "atif",
  "indian",
  "bhangra",
  "ghazal",
  "urdu",
  "tamil",
  "telugu",
  "malayalam",
  "bhojpuri",
  "marathi",
  "bengali",
  "gujarati",
  "rajasthani",
  "kishore",
  "rafi",
  "lata",
  "mukesh",
  "asha",
  "pritam",
  "rahman",
  "kumar sanu",
  "udit narayan",
  "sonu nigam",
  "alka yagnik",
  "shreya",
  "badshah",
  "honey singh",
  "diljit",
  "sidhu",
  "ap dhillon",
  "karan aujla",
  "jubin",
  "darshan",
  "mohit chauhan",
  "shaadi",
  "shadi",
  "baraat",
  "mehndi",
  "sangeet",
  "bhajan",
  "aarti",
  "chalisa",
  "mantra",
  "garba",
  "dandiya",
  "navratri",
  "purane",
  "barsaat",
  "barish",
  "saawan",
  "sawan",
  "mohabbat",
  "ishq",
  "dard",
  "judai",
  "dholak",
];

export function isIndicQuery(query: string): boolean {
  if (/[\u0900-\u097F\u0A00-\u0A7F]/.test(query)) return true;
  const lower = ` ${query.toLowerCase().replace(/[^a-z0-9\s]/g, " ")} `;
  return INDIC_KEYWORDS.some(
    (kw) => lower.includes(` ${kw} `) || lower.includes(` ${kw}s `),
  );
}

/**
 * Normalize natural-language wrappers the way Apple/Spotify do:
 * "songs for workout" → "workout", "best of 90s" → "90s",
 * "90s hindi hits" → "90s". Returns the core vibe phrase.
 */
export function normalizeVibeQuery(query: string): string {
  let q = ` ${query.toLowerCase().trim()} `;
  q = q.replace(/['’]/g, "");
  q = q.replace(/[^a-z0-9\s]/g, " ");
  // "songs/music for <x>" / "songs/music to <x> to" → "<x>"
  q = q.replace(
    /\b(songs?|music|tracks?|tunes|playlist)\s+(for|to)\b/g,
    " ",
  );
  // "best of <x>" / "top <x>" / "<x> hits/songs" → "<x>"
  q = q.replace(/\bbest\s+of\b/g, " ");
  q = q.replace(/\btop\s+\d*\b/g, " ");
  q = q.replace(/\b(hits?|classics?|evergreen|songs?|music|mix|collection)\b/g, " ");
  q = q.replace(/\b90\s*s\b/g, " 90s ");
  q = q.replace(/\b2000\s*s\b/g, " 2000s ");
  q = q.replace(/\b70\s*s\b/g, " 70s ");
  q = q.replace(/\b80\s*s\b/g, " 80s ");
  return q.replace(/\s+/g, " ").trim();
}

interface Trigger {
  pack: string;
  words: string[];
}

const TRIGGERS: Trigger[] = [
  { pack: "sufi", words: ["sufi", "soofi", "qawwali", "qaawali", "sufiana"] },
  {
    pack: "devotional",
    words: ["devotional", "bhajan", "bhakti", "aarti", "chalisa", "mantra", "spiritual", "krishna", "shiv"],
  },
  {
    pack: "wedding",
    words: ["wedding", "shaadi", "shadi", "baraat", "mehndi", "sangeet ceremony", "sangeet"],
  },
  {
    pack: "garba",
    words: ["garba", "dandiya", "navratri", "dandiya raas"],
  },
  {
    pack: "rain",
    words: ["rain", "rainy", "monsoon", "barsaat", "barish", "saawan", "sawan"],
  },
  {
    pack: "90s",
    words: ["90s", "nineties", "90 s"],
  },
  { pack: "2000s", words: ["2000s", "2000 s", "two thousands"] },
  {
    pack: "oldies",
    words: ["oldies", "retro", "golden", "kishore", "rafi", "lata", "70s", "80s", "classic hindi", "purane", "old hindi", "old songs", " old "],
  },
  { pack: "punjabi", words: ["punjabi", "bhangra", "gippy", "diljit"] },
  {
    pack: "romance",
    words: ["romance", "romantic", "love songs", "love", "mohabbat", "ishq"],
  },
  {
    pack: "sad",
    words: ["sad", "heartbreak", "breakup", "broken", "dard", "judai", "depressing"],
  },
  {
    pack: "indian",
    words: ["indian", "desi", "deshi", "bollywood", "hindi"],
  },
  {
    pack: "party",
    words: ["party", "dance", "club", "dj", "celebration"],
  },
  { pack: "workout", words: ["workout", "gym", "running", "jogging", "exercise", "training"] },
  {
    pack: "chill",
    words: ["chill", "lofi", "lo fi", "relax", "relaxing", "sleep", "peaceful", "calm", "study"],
  },
  {
    pack: "drive",
    words: ["drive", "driving", "road trip", "roadtrip", "travel", "long drive", "car"],
  },
];

/** Escape regex metacharacters so a trigger word/phrase matches literally. */
function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Return the vibe pack when the query is a genre/mood search, else null. */
export function detectVibe(query: string): VibePack | null {
  const core = ` ${normalizeVibeQuery(query)} `;
  if (!core.trim()) return null;
  const isIndic = isIndicQuery(query);

  for (const { pack, words } of TRIGGERS) {
    for (const raw of words) {
      // Triggers may carry padding (" old ") or multi-word phrases
      // ("road trip"); normalise to a bare phrase so the \b anchors match
      // the whole word/phrase instead of substrings ("rain" inside "Train").
      const w = raw.trim().replace(/\s+/g, " ");
      if (!w) continue;
      if (new RegExp("\\b" + escapeRegExp(w) + "\\b").test(core)) {
        if (INHERENTLY_INDIC_PACKS.has(pack)) {
          return INDIC_VIBES[pack] ?? null;
        }
        if (isIndic) {
          return INDIC_VIBES[pack] ?? GLOBAL_VIBES[pack] ?? null;
        }
        return GLOBAL_VIBES[pack] ?? INDIC_VIBES[pack] ?? null;
      }
    }
  }
  return null;
}

/** Normalized title keys for the ranking boost (undefined = no vibe). */
export function seedTitleKeys(pack: VibePack | null): Set<string> | undefined {
  if (!pack) return undefined;
  return new Set(pack.titles.map((t) => nameKey(t)));
}
