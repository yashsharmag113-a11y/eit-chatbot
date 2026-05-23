import http from "node:http";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { existsSync } from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dataDir = path.join(__dirname, "data");
const publicDir = path.join(__dirname, "public");
const knowledgePath = path.join(dataDir, "knowledge.json");
const leadsPath = path.join(dataDir, "leads.json");

loadEnv();

const config = {
  port: Number(process.env.PORT || 3000),
  openaiApiKey: process.env.OPENAI_API_KEY || "",
  openaiModel: process.env.OPENAI_MODEL || "gpt-5.5",
  useOpenAI: String(process.env.USE_OPENAI || "false").toLowerCase() === "true",
  wordpressUrl: normalizeBaseUrl(process.env.WORDPRESS_URL || ""),
  businessName: process.env.BUSINESS_NAME || "Our business",
  botName: process.env.BOT_NAME || "Website Assistant",
  primaryColor: process.env.BOT_PRIMARY_COLOR || "#146C94",
  accentColor: process.env.BOT_ACCENT_COLOR || "#F6B17A"
};

if (process.argv.includes("--sync")) {
  await ensureStorage();
  const result = await syncWordPress();
  console.log(`Synced ${result.pages} items into ${result.chunks} searchable chunks.`);
  process.exit(0);
}

await ensureStorage();

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host}`);

    if (req.method === "OPTIONS") {
      return sendEmpty(res, 204);
    }

    if (req.method === "GET" && url.pathname === "/api/status") {
      const knowledge = await readJson(knowledgePath, []);
      return sendJson(res, 200, {
        ok: true,
        businessName: config.businessName,
        botName: config.botName,
        chunks: knowledge.length,
        wordpressUrl: config.wordpressUrl
      });
    }

    if (req.method === "POST" && url.pathname === "/api/sync") {
      const result = await syncWordPress();
      return sendJson(res, 200, { ok: true, ...result });
    }

    if (req.method === "POST" && url.pathname === "/api/setup") {
      if (!isLocalRequest(req)) {
        return sendJson(res, 403, { error: "Setup is only available on this computer." });
      }

      const body = await readBody(req);
      const setup = sanitizeSetup(body);
      if (!setup.openaiApiKey || !setup.wordpressUrl || !setup.businessName) {
        return sendJson(res, 400, { error: "API key, WordPress URL, and business name are required." });
      }

      await writeFile(path.join(__dirname, ".env"), buildEnv(setup), "utf8");
      Object.assign(process.env, {
        OPENAI_API_KEY: setup.openaiApiKey,
        OPENAI_MODEL: setup.openaiModel,
        USE_OPENAI: "true",
        WORDPRESS_URL: setup.wordpressUrl,
        BUSINESS_NAME: setup.businessName,
        BOT_NAME: setup.botName,
        PORT: String(config.port)
      });
      config.openaiApiKey = setup.openaiApiKey;
      config.openaiModel = setup.openaiModel;
      config.useOpenAI = true;
      config.wordpressUrl = normalizeBaseUrl(setup.wordpressUrl);
      config.businessName = setup.businessName;
      config.botName = setup.botName;

      return sendJson(res, 200, { ok: true });
    }

    if (req.method === "POST" && url.pathname === "/api/chat") {
      const body = await readBody(req);
      const message = String(body.message || "").trim();
      if (!message) return sendJson(res, 400, { error: "Message is required." });

      const knowledge = await readJson(knowledgePath, []);
      const matches = searchKnowledge(message, knowledge, 6);
      const answer = await answerWithOpenAI(message, matches);
      const leadIntent = detectLeadIntent(message, answer);

      return sendJson(res, 200, {
        answer,
        leadIntent,
        sources: matches.slice(0, 3).map((item) => ({
          title: item.title,
          url: item.url
        }))
      });
    }

    if (req.method === "POST" && url.pathname === "/api/lead") {
      const body = await readBody(req);
      const lead = sanitizeLead(body);
      if (!lead.name && !lead.phone && !lead.email) {
        return sendJson(res, 400, { error: "Name, phone, or email is required." });
      }

      const leads = await readJson(leadsPath, []);
      const savedLead = {
        id: randomUUID(),
        createdAt: new Date().toISOString(),
        ...lead
      };
      leads.push(savedLead);
      await writeJson(leadsPath, leads);
      return sendJson(res, 200, { ok: true, lead: savedLead });
    }

    if (req.method === "GET") {
      return serveStatic(url.pathname, res);
    }

    sendJson(res, 404, { error: "Not found." });
  } catch (error) {
    console.error(error);
    sendJson(res, 500, { error: "Server error.", detail: error.message });
  }
});

server.listen(config.port, () => {
  console.log(`Chatbot server running at http://localhost:${config.port}`);
});

async function syncWordPress() {
  if (!config.wordpressUrl) {
    throw new Error("WORDPRESS_URL is missing in .env");
  }

  const types = ["pages", "posts"];
  const allItems = [];

  for (const type of types) {
    for (let page = 1; page <= 10; page += 1) {
      const endpoint = `${config.wordpressUrl}/wp-json/wp/v2/${type}?per_page=100&page=${page}&_fields=link,title,content,excerpt,modified`;
      const response = await fetch(endpoint);
      if (response.status === 400 || response.status === 404) break;
      if (!response.ok) throw new Error(`WordPress ${type} fetch failed: ${response.status}`);
      const items = await response.json();
      if (!Array.isArray(items) || items.length === 0) break;
      allItems.push(...items.map((item) => ({ ...item, type })));
      if (items.length < 100) break;
    }
  }

  if (allItems.length === 0) {
    const crawled = await crawlWebsite(config.wordpressUrl, 45);
    const chunks = [];
    for (const item of crawled) {
      for (const [index, text] of chunkText(item.text, 900).entries()) {
        chunks.push({
          id: `page:${item.url}:${index}`,
          type: "page",
          title: item.title,
          url: item.url,
          modified: new Date().toISOString(),
          text,
          tokens: tokenize(`${item.title} ${text}`)
        });
      }
    }
    await writeJson(knowledgePath, chunks);
    return { pages: crawled.length, chunks: chunks.length, mode: "crawler" };
  }

  const chunks = [];
  for (const item of allItems) {
    const title = decodeHtml(stripHtml(item.title?.rendered || "Untitled"));
    const body = decodeHtml(stripHtml(`${item.excerpt?.rendered || ""}\n${item.content?.rendered || ""}`));
    for (const [index, text] of chunkText(body, 900).entries()) {
      chunks.push({
        id: `${item.type}:${item.link}:${index}`,
        type: item.type,
        title,
        url: item.link,
        modified: item.modified,
        text,
        tokens: tokenize(`${title} ${text}`)
      });
    }
  }

  await writeJson(knowledgePath, chunks);
  return { pages: allItems.length, chunks: chunks.length, mode: "wordpress-api" };
}

async function crawlWebsite(baseUrl, maxPages) {
  const origin = new URL(baseUrl).origin;
  const queue = [origin];
  const visited = new Set();
  const pages = [];

  while (queue.length && pages.length < maxPages) {
    const currentUrl = queue.shift();
    if (!currentUrl || visited.has(currentUrl)) continue;
    visited.add(currentUrl);

    try {
      const response = await fetch(currentUrl, {
        headers: { "User-Agent": "EIT Chatbot Knowledge Sync" }
      });
      const contentType = response.headers.get("content-type") || "";
      if (!response.ok || !contentType.includes("text/html")) continue;

      const html = await response.text();
      const title = decodeHtml(stripHtml((html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || currentUrl));
      const text = decodeHtml(stripHtml(html));
      if (text.length > 250) {
        pages.push({ title, url: currentUrl, text });
      }

      for (const link of extractInternalLinks(html, origin)) {
        if (!visited.has(link) && queue.length < maxPages * 3) queue.push(link);
      }
    } catch (error) {
      console.warn(`Could not crawl ${currentUrl}: ${error.message}`);
    }
  }

  return pages;
}

function extractInternalLinks(html, origin) {
  const links = new Set();
  const blocked = /\.(jpg|jpeg|png|gif|webp|svg|pdf|doc|docx|xls|xlsx|zip|rar|mp4|mp3)$/i;
  for (const match of String(html).matchAll(/href=["']([^"']+)["']/gi)) {
    try {
      const url = new URL(match[1], origin);
      url.hash = "";
      if (url.origin !== origin) continue;
      if (blocked.test(url.pathname)) continue;
      if (url.pathname.includes("/wp-admin")) continue;
      links.add(url.toString().replace(/\/$/, ""));
    } catch {
      // Ignore invalid links.
    }
  }
  return [...links];
}

async function answerWithOpenAI(message, matches) {
  if (!config.useOpenAI || !config.openaiApiKey) {
    return buildExtractiveAnswer(message, matches, "Website data se ye information mili:");
  }

  const context = matches.length
    ? matches.map((item, index) => `Source ${index + 1}: ${item.title}\nURL: ${item.url}\n${item.text}`).join("\n\n")
    : "No relevant website content was found.";

  const instructions = [
    `You are ${config.botName}, a helpful website assistant for ${config.businessName}.`,
    "Answer only from the provided website context.",
    "If the answer is not present, say that the team can help and ask for contact details.",
    "Keep replies concise, warm, and sales-friendly.",
    "If the user shows buying intent, invite them to share name and phone/email for a callback.",
    "Reply in the same language as the user when possible."
  ].join(" ");

  const response = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${config.openaiApiKey}`
    },
    body: JSON.stringify({
      model: config.openaiModel,
      instructions,
      input: `Website context:\n${context}\n\nVisitor question:\n${message}`,
      max_output_tokens: 450
    })
  });

  const data = await response.json();
  if (!response.ok) {
    return buildExtractiveAnswer(
      message,
      matches,
      "Website data se ye information mili:"
    );
  }

  return extractResponseText(data) || "Sorry, mujhe abhi clear answer nahi mila. Aap apna naam aur phone/email share kar dein, team aapko help kar degi.";
}

function buildExtractiveAnswer(message, matches, prefix) {
  const greeting = buildGreetingAnswer(message);
  if (greeting) return greeting;

  if (!matches.length) {
    return `Thank you for reaching out to EIT Faridabad.\n\nI could not find an exact match for your question in the available website information. Please share your name, phone number, and the course you are interested in, and our admission team will guide you with the right details.`;
  }

  const quickAnswer = buildKnownEitAnswer(message, prefix);
  if (quickAnswer) return quickAnswer;

  const querySet = new Set(tokenize(message));
  const sentences = matches
    .flatMap((item) =>
      item.text
        .split(/(?<=[.!?])\s+|\n+/)
        .map((sentence) => ({
          sentence: sentence.trim(),
          score: tokenize(sentence).reduce((sum, token) => sum + (querySet.has(token) ? 1 : 0), 0),
          source: item.title
        }))
    )
    .filter((item) => item.sentence.length > 45)
    .sort((a, b) => b.score - a.score)
    .slice(0, 5);

  const bestText = sentences.length
    ? sentences.map((item) => item.sentence).join(" ")
    : matches.slice(0, 2).map((item) => item.text.slice(0, 450)).join(" ");

  const sourceTitle = matches[0]?.title ? `\n\nReference: ${matches[0].title}` : "";
  return `Thank you for your question.\n\nBased on the available EIT Faridabad website information:\n\n${bestText}${sourceTitle}\n\nFor admission support, please share your name, phone number, and preferred course so the team can assist you further.`.slice(0, 1400);
}

function buildKnownEitAnswer(message, prefix) {
  const text = message.toLowerCase();
  const courseAnswer = buildCourseSpecificAnswer(text);
  if (courseAnswer) return courseAnswer;

  if (/(scholarship|discount|tuition fee waiver|waiver)/i.test(text)) {
    return buildScholarshipAnswer();
  }

  if (/(fee|fees|cost|charges|structure|total fee|first year)/i.test(text)) {
    return buildFeeAnswer();
  }

  if (/(eligibility|eligible|criteria|admission criteria|qualification|minimum|12th|graduation|jee|cet|cuet|gate|cat|cmat)/i.test(text)) {
    return buildEligibilityOverview();
  }

  if (/(intake|seat|seats|branches|branch|program offered|programmes offered|courses offered)/i.test(text)) {
    return buildCourseIntakeAnswer();
  }

  if (/(program|course|branch|degree|b\.?tech|mba|bba|bca|mca|m\.?tech)/i.test(text)) {
    return buildCourseIntakeAnswer();
  }

  if (/(placement|package|ctc|recruit|job|internship)/i.test(text)) {
    return `EIT Faridabad highlights strong placement and industry exposure on its website.

Placement highlights:

- Highest package: 52 LPA
- Internship opportunities: 3500+
- Placement offers: 10,000+
- Placement rate: 95%
- Recruiting companies/partners: 500+
- Recruiters listed include TCS, IBM, KPMG, Infosys, Accenture, HSBC, Google, NIIT, Samsung, BSNL, IndiGo, and Air India

If you are interested in admission or placement details for a specific course, please share your name, phone number, and preferred programme.`;
  }

  if (/(about|college|institute|eit|echelon|affiliated|approval|aicte|ggsipu)/i.test(text)) {
    return `EIT Faridabad, also known as Echelon Institute of Technology, is an institute focused on experiential and future-ready education.

According to the website:

- Established with a focus on innovation, inquiry, and purposeful learning
- Affiliated to Guru Gobind Singh Indraprastha University (GGSIPU), Delhi
- Approved by AICTE
- B.Tech CSE accreditation by NBA is mentioned on the website
- Offers programmes in Engineering, Management, and Computer Applications

The institute focuses on academic learning, industry collaboration, placements, innovation, and student development.`;
  }

  if (/(admission|apply|eligibility|fee|scholarship|brochure|refund)/i.test(text)) {
    return `EIT Faridabad has a dedicated Admissions section for prospective students.

The website lists information for:

- Admission brochure
- Admission procedure
- Document checklist
- Online application
- Eligibility criteria
- Refund policy
- Fee structure
- Scholarship
- IPU CET 2026-27

To guide you accurately, please share your name, phone number, preferred course, and current qualification.`;
  }

  return "";
}

const eitCourses = [
  { keys: ["btech civil", "civil engineering", "ce"], name: "B.Tech Civil Engineering", duration: "4 years", level: "UG", intake: "30", route: "JEE Main", eligibility: "10+2 with minimum 55% aggregate. Physics and Mathematics compulsory, plus one of Chemistry/Biotechnology/Biology/Technical Vocational Subject.", fee: "Rs. 1,86,200 first year" },
  { keys: ["btech cse", "computer science", "cse"], name: "B.Tech Computer Science & Engineering", duration: "4 years", level: "UG", intake: "240", route: "JEE Main", eligibility: "10+2 with minimum 55% aggregate. Physics and Mathematics compulsory, plus one of Chemistry/Biotechnology/Biology/Technical Vocational Subject.", fee: "Rs. 1,86,200 first year" },
  { keys: ["aiml", "ai ml", "artificial intelligence machine learning"], name: "B.Tech CSE (Artificial Intelligence & Machine Learning)", duration: "4 years", level: "UG", intake: "60", route: "JEE Main", eligibility: "10+2 with minimum 55% aggregate. Physics and Mathematics compulsory, plus one of Chemistry/Biotechnology/Biology/Technical Vocational Subject.", fee: "Rs. 1,86,200 first year" },
  { keys: ["data science", "cse ds"], name: "B.Tech CSE (Data Science)", duration: "4 years", level: "UG", intake: "60", route: "JEE Main", eligibility: "10+2 with minimum 55% aggregate. Physics and Mathematics compulsory, plus one of Chemistry/Biotechnology/Biology/Technical Vocational Subject.", fee: "Rs. 1,86,200 first year" },
  { keys: ["cyber security", "cse cs"], name: "B.Tech CSE (Cyber Security)", duration: "4 years", level: "UG", intake: "60", route: "JEE Main", eligibility: "10+2 with minimum 55% aggregate. Physics and Mathematics compulsory, plus one of Chemistry/Biotechnology/Biology/Technical Vocational Subject.", fee: "Rs. 1,86,200 first year" },
  { keys: ["iot", "blockchain"], name: "B.Tech CSE (IoT & Cyber Security including Blockchain)", duration: "4 years", level: "UG", intake: "60", route: "JEE Main", eligibility: "10+2 with minimum 55% aggregate. Physics and Mathematics compulsory, plus one of Chemistry/Biotechnology/Biology/Technical Vocational Subject.", fee: "Rs. 1,86,200 first year" },
  { keys: ["artificial intelligence and data science", "ai ds"], name: "B.Tech Artificial Intelligence & Data Science", duration: "4 years", level: "UG", intake: "60", route: "JEE Main", eligibility: "10+2 with minimum 55% aggregate. Physics and Mathematics compulsory, plus one of Chemistry/Biotechnology/Biology/Technical Vocational Subject.", fee: "Rs. 1,86,200 first year" },
  { keys: ["robotics", "robotics ai"], name: "B.Tech Robotics & Artificial Intelligence", duration: "4 years", level: "UG", intake: "60", route: "JEE Main", eligibility: "10+2 with minimum 55% aggregate. Physics and Mathematics compulsory, plus one of Chemistry/Biotechnology/Biology/Technical Vocational Subject.", fee: "Rs. 1,86,200 first year" },
  { keys: ["mechatronics"], name: "B.Tech Mechatronics", duration: "4 years", level: "UG", intake: "30", route: "JEE Main", eligibility: "10+2 with minimum 55% aggregate. Physics and Mathematics compulsory, plus one of Chemistry/Biotechnology/Biology/Technical Vocational Subject.", fee: "Rs. 1,86,200 first year" },
  { keys: ["ece", "electronics", "communication"], name: "B.Tech Electronics & Communication Engineering", duration: "4 years", level: "UG", intake: "30", route: "JEE Main", eligibility: "10+2 with minimum 55% aggregate. Physics and Mathematics compulsory, plus one of Chemistry/Biotechnology/Biology/Technical Vocational Subject.", fee: "Rs. 1,86,200 first year" },
  { keys: ["mechanical", "btech me"], name: "B.Tech Mechanical Engineering", duration: "4 years", level: "UG", intake: "30", route: "JEE Main", eligibility: "10+2 with minimum 55% aggregate. Physics and Mathematics compulsory, plus one of Chemistry/Biotechnology/Biology/Technical Vocational Subject.", fee: "Rs. 1,86,200 first year" },
  { keys: ["bca data", "bca ds"], name: "BCA (Data Science)", duration: "4 years", level: "UG", intake: "60", route: "CET, then CUET", eligibility: "10+2 with minimum 50% aggregate. Mathematics/Computer Science/Computer Applications required.", fee: "Rs. 1,46,600 first year" },
  { keys: ["bca"], name: "Bachelor of Computer Applications (BCA)", duration: "4 years", level: "UG", intake: "120", route: "CET, then CUET", eligibility: "10+2 with minimum 50% aggregate. Mathematics/Computer Science/Computer Applications required.", fee: "Rs. 1,46,600 first year" },
  { keys: ["bba digital", "digital marketing"], name: "BBA (Digital Marketing)", duration: "4 years", level: "UG", intake: "60", route: "CET, then CUET", eligibility: "10+2 with minimum 50% aggregate. English is compulsory.", fee: "Rs. 1,50,500 first year" },
  { keys: ["bba financial", "financial services", "banking"], name: "BBA (Financial Services and Banking)", duration: "4 years", level: "UG", intake: "60", route: "CET, then CUET", eligibility: "10+2 with minimum 50% aggregate. English is compulsory.", fee: "Rs. 1,50,500 first year" },
  { keys: ["bba"], name: "Bachelor of Business Administration (BBA)", duration: "4 years", level: "UG", intake: "120", route: "CET, then CUET", eligibility: "10+2 with minimum 50% aggregate. English is compulsory.", fee: "Rs. 1,50,500 first year" },
  { keys: ["mba"], name: "Master of Business Administration (MBA)", duration: "2 years", level: "PG", intake: "60", route: "CAT / CMAT / CET", eligibility: "Graduation with minimum 50%. Admission as per merit.", fee: "Rs. 2,20,700 first year" },
  { keys: ["mca"], name: "Master of Computer Applications (MCA)", duration: "2 years", level: "PG", intake: "60", route: "CET", eligibility: "Graduation with Mathematics at 10+2 or graduation level, minimum 50%.", fee: "Rs. 2,20,700 first year" },
  { keys: ["mtech cse", "m.tech cse", "m tech cse"], name: "M.Tech Computer Science & Engineering", duration: "2 years", level: "PG", intake: "12", route: "GATE / CET", eligibility: "B.Tech/BE in relevant branch with minimum 60%.", fee: "Rs. 1,41,500 first year" },
  { keys: ["mtech mechanical", "m.tech mechanical", "m tech mechanical"], name: "M.Tech Mechanical Engineering", duration: "2 years", level: "PG", intake: "12", route: "GATE / CET", eligibility: "B.Tech/BE in relevant branch with minimum 60%.", fee: "Rs. 1,41,500 first year" }
];

function buildCourseSpecificAnswer(text) {
  const course = eitCourses.find((item) => item.keys.some((key) => text.includes(key)));
  if (!course) return "";

  return `${course.name} at EIT Faridabad

- Duration: ${course.duration}
- Level: ${course.level}
- Intake: ${course.intake} seats
- Admission through: ${course.route}
- Eligibility: ${course.eligibility}
- Fee: ${course.fee}

For exact counselling and admission support, please share your name, phone number, and current qualification.`;
}

function buildEligibilityOverview() {
  return `Eligibility criteria at EIT Faridabad, based on the Admissions 2026-27 information:

- B.Tech programmes: 10+2 with minimum 55% aggregate. Physics and Mathematics are compulsory, plus one of Chemistry/Biotechnology/Biology/Technical Vocational Subject. Admission is through JEE Main merit and counselling.
- BCA and BCA Data Science: 10+2 with minimum 50% aggregate. Mathematics/Computer Science/Computer Applications required. Admission through CET, then CUET.
- BBA, BBA Digital Marketing, BBA Financial Services: 10+2 with minimum 50% aggregate. English compulsory. Admission through CET, then CUET.
- MBA: Graduation with minimum 50%. Admission through CAT / CMAT / CET merit.
- MCA: Graduation with Mathematics at 10+2 or graduation level, minimum 50%. Admission through CET.
- M.Tech CSE / Mechanical: B.Tech/BE in relevant branch with minimum 60%. Admission through GATE / CET.

If you tell me your preferred course, I can share its intake, fee, and admission route.`;
}

function buildCourseIntakeAnswer() {
  return `EIT Faridabad programmes and intake for Admission 2026-27:

Engineering & Technology:
- B.Tech CSE: 240 seats
- B.Tech Mechanical: 30 seats
- B.Tech Civil: 30 seats
- B.Tech ECE: 30 seats
- B.Tech CSE AI & ML: 60 seats
- B.Tech CSE Data Science: 60 seats
- B.Tech CSE Cyber Security: 60 seats
- B.Tech CSE IoT & Cyber Security including Blockchain: 60 seats
- B.Tech Artificial Intelligence & Data Science: 60 seats
- B.Tech Robotics & AI: 60 seats
- B.Tech Mechatronics: 30 seats
- M.Tech CSE: 12 seats
- M.Tech Mechanical: 12 seats

Computer Applications:
- BCA General: 120 seats
- BCA Data Science: 60 seats
- MCA: 60 seats

Management:
- BBA General: 120 seats
- BBA Digital Marketing: 60 seats
- BBA Financial Services and Banking: 60 seats
- MBA: 60 seats`;
}

function buildFeeAnswer() {
  return `EIT Faridabad fee structure information from the website:

- B.Tech: approx. Rs. 1,86,200 first year
- BBA: approx. Rs. 1,50,500 first year
- BCA: approx. Rs. 1,46,600 first year
- M.Tech: approx. Rs. 1,41,500 first year
- MBA: approx. Rs. 2,20,700 first year
- MCA: approx. Rs. 2,20,700 first year

The fee includes components such as university fee, security deposit, alumni fee, tuition fee, and examination fee. For the latest payable amount and payment schedule, please share the course you are interested in.`;
}

function buildScholarshipAnswer() {
  return `EIT Faridabad scholarship information from the website:

Academic / entrance based:
- 12th marks: 95.01% and above - 50%; 90.01% to 95% - 35%; 85% to 90% - 25%
- JEE Main: 95.01 percentile and above - 50%; 90.01 to 95 - 35%; 85 to 90 - 25%; 80 to 85 - 20%
- CUET UG 2026: 95.01 percentile and above - 50%; 90.01 to 95 - 35%; 85.01 to 90 - 25%; 80 to 85 - 20%
- CAT / CMAT: 90.01 percentile and above - 50%; 85.01 to 90 - 35%; 80.01 to 85 - 25%; 75 to 80 - 10%

Special categories:
- Defence current/ex-service: 15%
- EIT alumni: 10%
- Single girl child / single parent: 20%
- Sibling of Echelonian: 10%
- National level sports participation: 25%
- National level sports medal winner: 50%
- State level sports medal winner: 25%

Scholarships are conditional and subject to institute criteria.`;
}

function buildGreetingAnswer(message) {
  const text = message.trim().toLowerCase();
  if (!/^(hi|hii|hello|hey|namaste|namaskar|good morning|good afternoon|good evening|hola|helo|hy)[!. ]*$/i.test(text)) {
    return "";
  }

  return `Hello, welcome to EIT Faridabad.

I can help you with information about:

- Courses and specialisations
- Admissions and eligibility
- Fees and scholarships
- Placements and recruiters
- Campus, approvals, and facilities

You can ask your question here. For a callback from the admission team, please share your name, phone number, and preferred course.`;
}

function searchKnowledge(query, knowledge, limit) {
  const queryTokens = tokenize(query);
  const querySet = new Set(queryTokens);
  return knowledge
    .map((item) => {
      const haystack = item.tokens || tokenize(`${item.title} ${item.text}`);
      const score = haystack.reduce((sum, token) => sum + (querySet.has(token) ? 1 : 0), 0);
      const titleBoost = tokenize(item.title || "").reduce((sum, token) => sum + (querySet.has(token) ? 2 : 0), 0);
      return { ...item, score: score + titleBoost };
    })
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}

function detectLeadIntent(message, answer) {
  const text = `${message} ${answer}`.toLowerCase();
  return [
    "price",
    "pricing",
    "cost",
    "quote",
    "demo",
    "call",
    "contact",
    "book",
    "buy",
    "lead",
    "callback",
    "charges",
    "fees",
    "rate",
    "service lena",
    "phone",
    "whatsapp"
  ].some((word) => text.includes(word));
}

function sanitizeLead(body) {
  return {
    name: clean(body.name, 80),
    phone: clean(body.phone, 30),
    email: clean(body.email, 120),
    message: clean(body.message, 500),
    pageUrl: clean(body.pageUrl, 500),
    source: clean(body.source || "chatbot", 80)
  };
}

function sanitizeSetup(body) {
  return {
    openaiApiKey: clean(body.openaiApiKey, 300),
    openaiModel: clean(body.openaiModel || "gpt-5.5", 80),
    wordpressUrl: normalizeBaseUrl(clean(body.wordpressUrl, 500)),
    businessName: clean(body.businessName, 120),
    botName: clean(body.botName || "Website Assistant", 120)
  };
}

function buildEnv(setup) {
  return [
    `OPENAI_API_KEY=${setup.openaiApiKey}`,
    `OPENAI_MODEL=${setup.openaiModel}`,
    "USE_OPENAI=true",
    `WORDPRESS_URL=${setup.wordpressUrl}`,
    `BUSINESS_NAME=${setup.businessName}`,
    `BOT_NAME=${setup.botName}`,
    `BOT_PRIMARY_COLOR=${config.primaryColor}`,
    `BOT_ACCENT_COLOR=${config.accentColor}`,
    `PORT=${config.port}`,
    ""
  ].join("\n");
}

function clean(value, maxLength) {
  return String(value || "").trim().slice(0, maxLength);
}

function extractResponseText(data) {
  if (data.output_text) return data.output_text.trim();
  return (data.output || [])
    .flatMap((item) => item.content || [])
    .map((part) => part.text || "")
    .join("")
    .trim();
}

function chunkText(text, size) {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (!normalized) return [];
  const chunks = [];
  for (let index = 0; index < normalized.length; index += size) {
    chunks.push(normalized.slice(index, index + size));
  }
  return chunks;
}

function tokenize(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/[^a-z0-9\u0900-\u097f]+/g, " ")
    .split(/\s+/)
    .filter((token) => token.length > 2);
}

function stripHtml(html) {
  return String(html || "")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ");
}

function decodeHtml(text) {
  return String(text || "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#039;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, " ");
}

async function serveStatic(pathname, res) {
  const requested = pathname === "/" ? "/demo.html" : pathname;
  const filePath = path.normalize(path.join(publicDir, requested));
  if (!filePath.startsWith(publicDir)) return sendJson(res, 403, { error: "Forbidden." });
  if (!existsSync(filePath)) return sendJson(res, 404, { error: "Not found." });

  const content = await readFile(filePath);
  const ext = path.extname(filePath);
  const contentType = {
    ".html": "text/html; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8"
  }[ext] || "text/plain; charset=utf-8";

  res.writeHead(200, { "Content-Type": contentType });
  res.end(content);
}

async function readBody(req) {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  return raw ? JSON.parse(raw) : {};
}

function sendJson(res, status, payload) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Allow-Methods": "GET,POST,OPTIONS"
  });
  res.end(JSON.stringify(payload));
}

function sendEmpty(res, status) {
  res.writeHead(status, {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Allow-Methods": "GET,POST,OPTIONS"
  });
  res.end();
}

async function ensureStorage() {
  await mkdir(dataDir, { recursive: true });
  if (!existsSync(knowledgePath)) await writeJson(knowledgePath, []);
  if (!existsSync(leadsPath)) await writeJson(leadsPath, []);
}

async function readJson(filePath, fallback) {
  try {
    return JSON.parse(await readFile(filePath, "utf8"));
  } catch {
    return fallback;
  }
}

async function writeJson(filePath, data) {
  await writeFile(filePath, `${JSON.stringify(data, null, 2)}\n`, "utf8");
}

function normalizeBaseUrl(url) {
  return String(url || "").trim().replace(/\/+$/, "");
}

function isLocalRequest(req) {
  const address = req.socket.remoteAddress || "";
  return address === "::1" || address === "127.0.0.1" || address === "::ffff:127.0.0.1";
}

function loadEnv() {
  const envPath = path.join(__dirname, ".env");
  if (!existsSync(envPath)) return;
  const lines = readFileSync(envPath, "utf8").split(/\r?\n/);
  for (const line of lines) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/i);
    if (!match || process.env[match[1]]) continue;
    process.env[match[1]] = match[2].replace(/^["']|["']$/g, "");
  }
}
