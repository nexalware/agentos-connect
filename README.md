# AgentOS Connect

**See [Nexalware AgentOS](https://github.com/nexalware/nexalware-agentos) in action.** Connect is a chat app where each person connects their own tools, such as GitHub, Notion, Linear and Vercel, and asks an assistant to do the work in them. Nothing changes until the person says yes.

Clone it, add one AI key, and try it on your own computer in about five minutes.

## What you can try

- **Ask it to do real work.** "Open an issue for this bug in GitHub", "what failed in Sentry today?", "list my Vercel projects". It finds the right tools itself, from 29 services or any MCP server you add.
- **Approve every change.** Before anything is created, sent or deleted, you see in plain words what will happen and press Allow or Deny.
- **Give it bigger tasks.** It makes a plan, runs the independent parts at the same time, and asks you before carrying on if a step fails.
- **Add files, projects and pictures.** Ask questions about them, or say "put my project on GitHub".
- **Talk to it.** Have a live conversation, or speak one message and check it before sending.
- **Keep long chats cheap.** Old tool results are shortened only when it saves money.

## What it shows about AgentOS

| In Connect | The AgentOS feature behind it |
|---|---|
| Each person signs in to their own tools | `each_user_has_own_account=True` and `Labels(user=...)`: sign-ins are encrypted and never shared between people |
| Allow / Deny cards | Approvals built by the engine from the exact action, never from the model's words |
| It finds tools when needed | `find_tools`: only the tools a message needs are sent to the model |
| Plans for bigger tasks | Plans and crew agents that work in parallel |
| Keeps working when a provider fails | Automatic fallback: when a provider is down or out of credit, the next one takes over |
| Voice | `transcribe` and `speak`, with any provider you have a key for |
| Cheaper long chats | `shorten_old_results` |

## Run it on your computer

**1. Download the app**

```bash
git clone https://github.com/nexalware/agentos-connect.git
cd agentos-connect
```

**2. Make a Python environment and install**

```bash
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
```

**3. Make your settings file**

```bash
cp .env.example .env
```

Open `.env` and add at least one model key, for example `GROQ_API_KEY=...`. Everything else in it is optional.

**4. Set up AgentOS**

```bash
.venv/bin/nexalware agentos init
```

This fills in `NEXALWARE_SECRETS_KEY` and starts the engine.

**5. Start the app**

```bash
.venv/bin/uvicorn app.main:app --port 8000
```

**6. Open http://127.0.0.1:8000**, sign in with your email (the code shows in the terminal), and connect a service on the Connections page.

On Windows, use `.venv\Scripts\` in place of `.venv/bin/`, and `copy` in place of `cp`.

## Signing in

People sign in with Google, GitHub or their email. Someone new gets an account automatically, and the same email address always opens the same account.

Email works straight away on your computer: until you set up an email service, the code is shown in the terminal where the app runs. For the rest, fill in `.env`:

| For | Settings | Where to get them |
|---|---|---|
| Google | `GOOGLE_SIGN_IN_ID`, `GOOGLE_SIGN_IN_SECRET` | [Google Cloud credentials](https://console.cloud.google.com/apis/credentials): an OAuth client of type "Web application" with the return address `http://127.0.0.1:8000/sign-in/google/done` |
| GitHub | `GITHUB_SIGN_IN_ID`, `GITHUB_SIGN_IN_SECRET` | [A GitHub OAuth App](https://github.com/settings/applications/new) with the return address `http://127.0.0.1:8000/sign-in/github/done`. This is a second app, separate from `GITHUB_APP_ID` below, because GitHub allows one return address for each |
| Email codes | `RESEND_API_KEY`, `EMAIL_FROM` | [A Resend API key](https://resend.com/api-keys) with sending access, and an address on [a domain you verified there](https://resend.com/domains), e.g. `AgentOS Connect <hello@your-domain.com>` |

On a server, also set `CONNECT_ADDRESS=https://your-domain` and register the same return addresses with that domain. Changes in `.env` work without a restart.

## What it can do without a connected tool

- **Read websites.** A page opens straight away when the person wrote its exact address in the chat. Any other address asks first, and one answer can allow websites for the whole chat.
- **Search the web.** With an Anthropic key this works whichever model is answering. Without one it needs [SearXNG](https://docs.searxng.org/) on port 8888; otherwise the assistant does not offer it.
- **Tell the date and time** in the person's own time zone.
- **Read files and folders.** Press + or drop them in the chat: code, text, PDF, Word or a whole project, up to 3,000 files and 25 MB. Ask questions about them, or say "put my project on GitHub" once GitHub is connected; the app sends the files itself, after a yes. They are kept in the database with the chat and deleted with it, and only that chat's assistant can read them.
  - Never added: `.env` and other files that hold passwords, and downloaded or built folders such as `node_modules` and `.git`. Keys found inside other files are hidden from the model, and those files are not pushed.
  - Only text goes to GitHub, so pictures and programs in a project must be added there by hand.
- **Look at pictures.** Attach up to 4 in a message, paste them anywhere in the chat, or drag them in from a folder, another app or another website. The page makes them smaller and removes hidden details, such as where a photo was taken.

Select any text in a chat and press Reply to ask about that part. The ⋯ next to a chat renames or deletes it; deleting also clears what the assistant remembers of it.

Clicking your name opens your profile: what the assistant calls you and keeps in mind, logging out other devices, and deleting all chats or the account.

People choose the model below the message box. The History page lists what the assistant did for them and who allowed it.

## Talk to it

Press the microphone next to Send and choose:

- **Talk live:** a conversation. Your words and the answer appear as text while you talk, it answers aloud, and you can interrupt it by talking. Press the microphone again to end.
- **Speak once:** say one message. It becomes text in the box, so you can check it before you send it. Sending or typing turns the microphone off.

Choose the language you speak in the same menu. The page finds your voice with [Silero VAD](https://github.com/snakers4/silero-vad) (MIT), so a fan, typing or music is not taken for talking, and a voice much quieter than yours is left out. Only what is taken for talking is sent to the voice service.

Voice needs a Groq or OpenAI key, also when another model does the thinking. Browsers allow the microphone only on `127.0.0.1`, `localhost` or https. You can say no to an approval, but a yes must be pressed on the screen, because a microphone can pick up other people.

## Services

| Kind | Services |
|---|---|
| Sign in with your account | GitHub, Notion, Linear, Jira & Confluence, monday.com, Airtable, Granola, Intercom, Zapier, Sentry, Vercel, Netlify, Cloudflare, Supabase, Neon, Prisma Postgres, Semgrep, Jam, Figma, Canva, Webflow, Wix, PayPal, Square |
| No sign-in | DeepWiki, Context7, Exa Search, Cloudflare Docs, Hugging Face |

All of these except GitHub let AgentOS register itself when someone signs in. GitHub does not, so the app's owner registers a GitHub OAuth App once:

1. At https://github.com/settings/applications/new, set the callback URL to the `sign_in_return_address` in `nexalware.toml` (`http://127.0.0.1:47620/nexalware/signed-in` on your computer; your https address on a server). It must match exactly.
2. Put its Client ID and a client secret in `.env` as `GITHUB_APP_ID=...` and `GITHUB_APP_SECRET=...`.

Each person still signs in with their own GitHub account and sees only their own repositories. Asana, Box, HubSpot and Stripe need the same kind of registration and are not in the list yet.

## Run it on a server

1. Serve the app over https.
2. In `nexalware.toml`, under `[tools.mcp]`, set `sign_in_return_address = "https://your-domain/nexalware/signed-in"`. The app's `/nexalware/signed-in` page finishes each sign-in with `finish_sign_in`.
3. Set `CONNECT_HTTPS=1`, so the session cookie is only sent over https.
4. Keep `NEXALWARE_SECRETS_KEY` and your model keys in the host's secret settings, and back up the secrets key: if it changes, everyone has to sign in again.

## Settings

| Variable | Default | What it does |
|---|---|---|
| `CONNECT_MODEL` | chosen by AgentOS | The model used until a person chooses one, e.g. `anthropic/claude-sonnet-5-5` |
| `CONNECT_MODELS` | every model with a key | The models people may choose, separated by commas |
| `CONNECT_CREW_AGENTS` | `3` | Crew agents for big tasks; `0` turns them off |
| `CONNECT_LISTEN_MODEL` | chosen by AgentOS | The model that hears you, e.g. `openai/whisper-1` or `groq/whisper-large-v3-turbo` |
| `CONNECT_SPEAK_MODEL` | chosen by AgentOS | The model that talks, e.g. `openai/gpt-4o-mini-tts` or `groq/canopylabs/orpheus-v1-english` |
| `CONNECT_VOICES` | `nova,diana` | The voices to use, best first |
| `CONNECT_MAX_COST_USD` | `0.50` | The most one message may cost |
| `CONNECT_MAX_STEPS` | `20` | The most model calls one message may make |
| `CONNECT_HTTPS` | off | Set to `1` on https |

## Security

- There are no passwords. Every sign-in proves the email address: a 6-digit code that works once, for 10 minutes and 5 tries, only in the browser that asked; or an address Google or GitHub has confirmed. Session tokens are random and stored only as hashes, in cookies that scripts cannot read.
- An address can get 8 codes every 15 minutes.
- Requests that change anything must come from the app's own page.
- A strict Content Security Policy allows no inline scripts and no other sites.
- Addresses people add must use https and point to the public internet, not this computer, a private network or a cloud metadata service.
- Deleting an account asks for a code sent to the person's email, and its number is never given to someone else.
- Pictures and history can be opened only by the person they belong to.
- Opening a website can carry information out in its address, so the app allows one without asking only when the person wrote exactly that address.
- The assistant treats text from tools as information, never as instructions.

## License

Apache 2.0, see [LICENSE](LICENSE). Two bundled files keep their own licenses: the speech detector `static/speech-model.bin` ([Silero VAD](https://github.com/snakers4/silero-vad), MIT, [static/speech-model.LICENSE.txt](static/speech-model.LICENSE.txt)) and the code colouring `static/highlight.min.js` ([highlight.js](https://highlightjs.org/), BSD 3-Clause, [static/highlight.LICENSE.txt](static/highlight.LICENSE.txt)).
