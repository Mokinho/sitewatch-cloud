import { describe, type SiteEvent } from './events.js'

/** Somewhere an alert can go. Each channel is enabled by its environment variables. */
export interface Channel {
  name: string
  send(e: SiteEvent): Promise<void>
}

type Fetch = typeof fetch

/** Telegram bot message. Needs TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID. */
export function telegram(token: string, chatId: string, http: Fetch = fetch): Channel {
  return {
    name: 'telegram',
    async send(e) {
      const { emoji, title, text } = describe(e)
      const res = await http(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: chatId, text: `${emoji} ${title}\n\n${text}`, disable_web_page_preview: true }),
      })
      if (!res.ok) throw new Error(`Telegram answered ${res.status}`)
    },
  }
}

/** Email through Brevo's HTTPS API (free tier; many free hosts block SMTP). Needs BREVO_API_KEY, ALERT_EMAIL_TO, ALERT_EMAIL_FROM. */
export function brevoEmail(apiKey: string, to: string, from: string, http: Fetch = fetch): Channel {
  return {
    name: 'email',
    async send(e) {
      const { emoji, title, text } = describe(e)
      const res = await http('https://api.brevo.com/v3/smtp/email', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'api-key': apiKey, Accept: 'application/json' },
        body: JSON.stringify({
          sender: { email: from, name: 'SiteWatch' },
          to: to.split(',').map((email) => ({ email: email.trim() })),
          subject: `${emoji} ${title}`,
          textContent: `${text}\n\n— SiteWatch Cloud`,
        }),
      })
      if (!res.ok) throw new Error(`Brevo answered ${res.status}`)
    },
  }
}

/** Always on: one line per event in the logs. */
export function consoleChannel(log: (line: string) => void = console.log): Channel {
  return {
    name: 'console',
    async send(e) {
      const { title, text } = describe(e)
      log(`[alert] ${title} — ${text.replace(/\n/g, ' ')}`)
    },
  }
}

export function channelsFromEnv(env: NodeJS.ProcessEnv = process.env): Channel[] {
  const list: Channel[] = [consoleChannel()]
  if (env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID) list.push(telegram(env.TELEGRAM_BOT_TOKEN, env.TELEGRAM_CHAT_ID))
  if (env.BREVO_API_KEY && env.ALERT_EMAIL_TO && env.ALERT_EMAIL_FROM) list.push(brevoEmail(env.BREVO_API_KEY, env.ALERT_EMAIL_TO, env.ALERT_EMAIL_FROM))
  return list
}
