# WordPress OpenAI Lead Chatbot

Embeddable website chatbot for WordPress sites. It syncs public WordPress pages/posts into a local knowledge base, answers visitor questions, and captures leads. It can run in free local mode without OpenAI billing.

## Setup

1. Copy `.env.example` to `.env`.
2. For free mode, keep `USE_OPENAI=false`. For AI-generated answers, add your `OPENAI_API_KEY` and set `USE_OPENAI=true`.
3. Set `WORDPRESS_URL` to your website URL.
4. Run:

```bash
npm run sync
npm start
```

Open `http://localhost:3000/demo.html` to test.

On Windows, you can create `.env` safely with:

```powershell
.\setup-env.ps1
```

## WordPress Integration

Add this before `</body>` in your WordPress theme, footer plugin, or custom HTML block:

```html
<script
  src="https://your-domain.com/widget.js"
  data-api-base="https://your-domain.com"
  data-title="Ask us anything"
  data-subtitle="AI assistant + quick callback"
  defer
></script>
```

When testing locally:

```html
<script src="http://localhost:3000/widget.js" data-api-base="http://localhost:3000" defer></script>
```

## API Routes

- `POST /api/chat` - ask a question.
- `POST /api/lead` - save a lead.
- `POST /api/sync` - refresh WordPress content.
- `GET /api/status` - health and knowledge count.

## Lead Storage

Leads are saved in `data/leads.json`. For production, connect this to a CRM, Google Sheet, email, or database.

## Notes

The bot only answers from synced website content. If the answer is not available, it asks for contact details so your team can follow up.
