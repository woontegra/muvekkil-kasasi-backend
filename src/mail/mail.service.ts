import nodemailer from 'nodemailer'
import type { Transporter } from 'nodemailer'
import { env } from '../config/env.js'
import { AppError } from '../middleware/errorHandler.js'
import {
  allowMailDevConsoleFallback,
  buildPasswordResetUrl,
  getAdminNotificationEmail,
  getAdminWhatsAppPaketTalepleriUrl,
  getFrontendBaseUrl,
  getMkLoginUrl,
  getMailFromAddress,
  getResolvedMailTransport
} from './mail.config.js'

export type SendPasswordResetEmailParams = {
  to: string
  plainToken: string
}

const RESET_SUBJECT = 'Müvekkil Kasa Defteri — Şifre Sıfırlama'
const TOKEN_EXPIRES_MINUTES = 30

let transporter: Transporter | null = null

function maskEmail(email: string): string {
  const [local, domain] = email.split('@')
  if (!domain || !local) return '***'
  const visible = local.length <= 2 ? local[0] ?? '*' : `${local.slice(0, 2)}***`
  return `${visible}@${domain}`
}

function getTransporter(): Transporter | null {
  const cfg = getResolvedMailTransport()
  if (!cfg.configured || !cfg.host || !cfg.port || !cfg.authUser || !cfg.authPass) return null

  if (!transporter) {
    transporter = nodemailer.createTransport({
      host: cfg.host,
      port: cfg.port,
      secure: cfg.secure,
      auth: {
        user: cfg.authUser,
        pass: cfg.authPass
      }
    })
  }
  return transporter
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function buildResetEmailHtml(resetUrl: string): string {
  const safeUrl = escapeHtml(resetUrl)
  const year = new Date().getFullYear()

  return `<!DOCTYPE html>
<html lang="tr" xmlns="http://www.w3.org/1999/xhtml">
<head>
  <meta http-equiv="Content-Type" content="text/html; charset=UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta name="x-apple-disable-message-reformatting" />
  <title>${RESET_SUBJECT}</title>
</head>
<body style="margin:0;padding:0;width:100% !important;background-color:#f3f6fb;-webkit-text-size-adjust:100%;-ms-text-size-adjust:100%;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#f3f6fb;margin:0;padding:0;width:100%;">
    <tr>
      <td align="center" style="padding:40px 16px;">
        <table role="presentation" width="600" cellspacing="0" cellpadding="0" border="0" style="width:100%;max-width:600px;background-color:#ffffff;border:1px solid #e2e8f0;border-radius:12px;box-shadow:0 4px 24px rgba(15,23,42,0.08);overflow:hidden;">
          <!-- Marka -->
          <tr>
            <td style="padding:32px 40px 24px 40px;font-family:'Segoe UI',Arial,Helvetica,sans-serif;">
              <p style="margin:0 0 4px;font-size:11px;font-weight:700;letter-spacing:0.14em;color:#64748b;text-transform:uppercase;">WOONTEGRA</p>
              <p style="margin:0;font-size:18px;font-weight:700;color:#0f172a;line-height:1.3;">Müvekkil Kasa Defteri</p>
            </td>
          </tr>
          <tr>
            <td style="padding:0 40px;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
                <tr><td style="border-top:1px solid #e2e8f0;font-size:0;line-height:0;">&nbsp;</td></tr>
              </table>
            </td>
          </tr>
          <!-- İçerik -->
          <tr>
            <td style="padding:28px 40px 8px 40px;font-family:'Segoe UI',Arial,Helvetica,sans-serif;">
              <h1 style="margin:0 0 12px;font-size:22px;font-weight:700;color:#0f172a;line-height:1.35;">Şifre Sıfırlama Talebi</h1>
              <p style="margin:0;font-size:15px;line-height:1.65;color:#334155;">Müvekkil Kasa Defteri hesabınız için şifre sıfırlama talebi aldık.</p>
            </td>
          </tr>
          <!-- Bilgi kutusu -->
          <tr>
            <td style="padding:20px 40px 8px 40px;font-family:'Segoe UI',Arial,Helvetica,sans-serif;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;">
                <tr>
                  <td style="padding:14px 16px;font-size:14px;line-height:1.6;color:#475569;">
                    Bu bağlantı <strong style="color:#0f172a;">${TOKEN_EXPIRES_MINUTES} dakika</strong> boyunca geçerlidir. Süre dolduysa yeniden şifre sıfırlama talebi oluşturabilirsiniz.
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <!-- Buton -->
          <tr>
            <td align="center" style="padding:28px 40px 8px 40px;font-family:'Segoe UI',Arial,Helvetica,sans-serif;">
              <table role="presentation" cellspacing="0" cellpadding="0" border="0" align="center">
                <tr>
                  <td align="center" bgcolor="#2563eb" style="background-color:#2563eb;border-radius:8px;">
                    <a href="${resetUrl}" target="_blank" style="display:inline-block;padding:14px 36px;font-family:'Segoe UI',Arial,Helvetica,sans-serif;font-size:16px;font-weight:600;color:#ffffff;text-decoration:none;border-radius:8px;line-height:1.2;mso-padding-alt:0;">Şifremi Sıfırla</a>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <!-- Yedek bağlantı -->
          <tr>
            <td style="padding:20px 40px 8px 40px;font-family:'Segoe UI',Arial,Helvetica,sans-serif;">
              <p style="margin:0 0 10px;font-size:13px;line-height:1.55;color:#64748b;">Buton çalışmazsa aşağıdaki bağlantıyı tarayıcınıza kopyalayabilirsiniz.</p>
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#f1f5f9;border:1px solid #e2e8f0;border-radius:6px;">
                <tr>
                  <td style="padding:12px 14px;font-size:12px;line-height:1.55;color:#2563eb;word-break:break-all;">
                    <a href="${resetUrl}" style="color:#2563eb;text-decoration:underline;word-break:break-all;">${safeUrl}</a>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <!-- Güvenlik -->
          <tr>
            <td style="padding:20px 40px 32px 40px;font-family:'Segoe UI',Arial,Helvetica,sans-serif;">
              <p style="margin:0;font-size:13px;line-height:1.6;color:#64748b;">Bu talebi siz oluşturmadıysanız bu e-postayı dikkate almayın. Şifreniz değiştirilmeyecektir.</p>
            </td>
          </tr>
          <!-- Footer -->
          <tr>
            <td style="padding:20px 40px 28px 40px;background-color:#f8fafc;border-top:1px solid #e2e8f0;font-family:'Segoe UI',Arial,Helvetica,sans-serif;">
              <p style="margin:0 0 8px;font-size:12px;line-height:1.55;color:#94a3b8;text-align:center;">Bu e-posta Woontegra Teknoloji Yazılım ve Dijital Hizmetler Ltd. Şti. tarafından gönderilmiştir.</p>
              <p style="margin:0;font-size:11px;line-height:1.4;color:#cbd5e1;text-align:center;">© ${year} Woontegra</p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`
}

function buildResetEmailText(resetUrl: string): string {
  return [
    'WOONTEGRA — Müvekkil Kasa Defteri',
    '',
    'Şifre Sıfırlama Talebi',
    '',
    'Müvekkil Kasa Defteri hesabınız için şifre sıfırlama talebi aldık.',
    '',
    `Bu bağlantı ${TOKEN_EXPIRES_MINUTES} dakika boyunca geçerlidir. Süre dolduysa yeniden şifre sıfırlama talebi oluşturabilirsiniz.`,
    '',
    'Şifrenizi sıfırlamak için bağlantı:',
    resetUrl,
    '',
    'Bu talebi siz oluşturmadıysanız bu e-postayı dikkate almayın. Şifreniz değiştirilmeyecektir.',
    '',
    '—',
    'Bu e-posta Woontegra Teknoloji Yazılım ve Dijital Hizmetler Ltd. Şti. tarafından gönderilmiştir.',
    `© ${new Date().getFullYear()} Woontegra`
  ].join('\n')
}

/**
 * Şifre sıfırlama e-postası gönderir.
 * SMTP yoksa development modunda bağlantıyı konsola yazar; hata fırlatmaz.
 */
export async function sendPasswordResetEmail(params: SendPasswordResetEmailParams): Promise<void> {
  const resetUrl = buildPasswordResetUrl(params.plainToken)
  const toMasked = maskEmail(params.to)

  console.info('[mail] Password reset mail attempt — recipient:', toMasked)

  const cfg = getResolvedMailTransport()
  const tx = getTransporter()
  const from = cfg.from ?? getMailFromAddress()

  if (!tx || !from) {
    if (allowMailDevConsoleFallback()) {
      console.info('[DEV ONLY] Password reset link:', resetUrl)
      console.info('[mail] Password reset mail skipped (SMTP not configured, MAIL_DEV_CONSOLE_FALLBACK)')
    return
    }
    console.error('[mail] Password reset mail FAILED — SMTP not configured')
    throw new AppError(
      503,
      'Şifre sıfırlama e-postası şu anda gönderilemiyor. Lütfen daha sonra tekrar deneyin.',
      'MAIL_NOT_CONFIGURED'
    )
  }

  try {
    await tx.sendMail({
      from,
      to: params.to,
      subject: RESET_SUBJECT,
      text: buildResetEmailText(resetUrl),
      html: buildResetEmailHtml(resetUrl)
    })
    console.info('[mail] Password reset mail sent successfully — recipient:', toMasked)
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    console.error('[mail] Password reset mail FAILED — recipient:', toMasked, '— error:', msg)
    throw new AppError(
      503,
      'Şifre sıfırlama e-postası gönderilemedi. Lütfen daha sonra tekrar deneyin.',
      'MAIL_SEND_FAILED'
    )
  }
}

const WELCOME_SUBJECT = 'Müvekkil Kasa üyeliğiniz aktif edildi'

export type SendWelcomeActivationEmailParams = {
  to: string
  plainToken: string
  buroAdi: string
  kullaniciAdi: string
  geciciSifre: string
  lisansBaslangic: string
  lisansBitis: string
  lisansAnahtari?: string | null
  musteriNo?: string | null
  activationExpiresHours: number
}

function formatDateTr(iso: string): string {
  try {
    return new Date(iso).toLocaleDateString('tr-TR', { day: 'numeric', month: 'long', year: 'numeric' })
  } catch {
    return iso
  }
}

function welcomeInfoBox(title: string, rows: Array<{ label: string; value: string; mono?: boolean }>): string {
  const lines = rows
    .map(
      (r) =>
        `<tr><td style="padding:6px 0;font-size:13px;color:#64748b;width:42%;vertical-align:top;">${escapeHtml(r.label)}</td><td style="padding:6px 0;font-size:14px;color:#0f172a;${r.mono ? 'font-family:Consolas,Monaco,monospace;' : ''}">${r.value}</td></tr>`,
    )
    .join('')
  return `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:0 0 16px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;">
    <tr><td style="padding:14px 16px 8px;font-family:'Segoe UI',Arial,sans-serif;">
      <p style="margin:0 0 10px;font-size:13px;font-weight:700;letter-spacing:0.04em;text-transform:uppercase;color:#475569;">${escapeHtml(title)}</p>
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0">${lines}</table>
    </td></tr>
  </table>`
}

function welcomeActionButton(href: string, label: string, bg: string): string {
  const safeHref = escapeHtml(href)
  const safeLabel = escapeHtml(label)
  return `<table role="presentation" cellspacing="0" cellpadding="0" style="display:inline-table;margin:0 8px 8px 0;vertical-align:top;">
  <tr>
    <td align="center" style="border-radius:8px;background:${bg};">
      <a href="${safeHref}" target="_blank" rel="noopener noreferrer" style="display:inline-block;padding:14px 28px;font-size:15px;font-weight:700;color:#ffffff;text-decoration:none;border-radius:8px;">${safeLabel}</a>
    </td>
  </tr>
</table>`
}

function buildWelcomeEmailHtml(params: SendWelcomeActivationEmailParams): string {
  const loginUrl = getMkLoginUrl()
  const safeLoginUrl = escapeHtml(loginUrl)
  const year = new Date().getFullYear()
  const baslangic = formatDateTr(params.lisansBaslangic)
  const bitis = formatDateTr(params.lisansBitis)
  const ownerEmail = params.to.trim().toLowerCase()

  const loginRows: Array<{ label: string; value: string; mono?: boolean }> = [
    {
      label: 'Müvekkil Kasa giriş adresi',
      value: `<a href="${safeLoginUrl}" style="color:#2563eb;word-break:break-all;">${safeLoginUrl}</a>`,
    },
    { label: 'Kullanıcı adı', value: escapeHtml(ownerEmail) },
    { label: 'Geçici şifre', value: escapeHtml(params.geciciSifre), mono: true },
  ]
  if (params.musteriNo?.trim()) {
    loginRows.push({ label: 'Müşteri No', value: escapeHtml(params.musteriNo.trim()), mono: true })
  }

  const licenseRows: Array<{ label: string; value: string; mono?: boolean }> = [
    { label: 'Büro', value: escapeHtml(params.buroAdi) },
  ]
  if (params.lisansAnahtari?.trim()) {
    licenseRows.push({
      label: 'Lisans anahtarı',
      value: escapeHtml(params.lisansAnahtari.trim()),
      mono: true,
    })
  }
  licenseRows.push(
    { label: 'Başlangıç tarihi', value: escapeHtml(baslangic) },
    { label: 'Bitiş tarihi', value: escapeHtml(bitis) },
  )

  return `<!DOCTYPE html>
<html lang="tr" xmlns="http://www.w3.org/1999/xhtml">
<head>
  <meta http-equiv="Content-Type" content="text/html; charset=UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${WELCOME_SUBJECT}</title>
</head>
<body style="margin:0;padding:0;width:100% !important;background-color:#f3f6fb;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#f3f6fb;">
    <tr>
      <td align="center" style="padding:40px 16px;">
        <table role="presentation" width="600" cellspacing="0" cellpadding="0" border="0" style="width:100%;max-width:600px;background-color:#ffffff;border:1px solid #e2e8f0;border-radius:12px;box-shadow:0 4px 24px rgba(15,23,42,0.08);">
          <tr>
            <td style="padding:32px 40px 24px;font-family:'Segoe UI',Arial,sans-serif;">
              <p style="margin:0 0 4px;font-size:11px;font-weight:700;letter-spacing:0.14em;color:#64748b;text-transform:uppercase;">WOONTEGRA</p>
              <p style="margin:0;font-size:18px;font-weight:700;color:#0f172a;">Müvekkil Kasa Defteri</p>
            </td>
          </tr>
          <tr>
            <td style="padding:0 40px;"><hr style="border:none;border-top:1px solid #e2e8f0;margin:0;" /></td>
          </tr>
          <tr>
            <td style="padding:28px 40px 8px;font-family:'Segoe UI',Arial,sans-serif;">
              <h1 style="margin:0 0 12px;font-size:22px;font-weight:700;color:#0f172a;">Müvekkil Kasa üyeliğiniz aktif edildi</h1>
              <p style="margin:0 0 12px;font-size:15px;line-height:1.65;color:#334155;"><strong>${escapeHtml(params.buroAdi)}</strong> için web tabanlı Müvekkil Kasa hesabınız hazır.</p>
              <p style="margin:0;font-size:14px;line-height:1.65;color:#475569;">Aşağıdaki bilgilerle giriş yapın; ilk girişte lisans anahtarınızı doğrulayıp şifrenizi güncellemeniz istenecektir.</p>
            </td>
          </tr>
          <tr>
            <td style="padding:8px 40px;font-family:'Segoe UI',Arial,sans-serif;">
              ${welcomeInfoBox('Giriş bilgileri', loginRows)}
              ${welcomeInfoBox('Lisans bilgileri', licenseRows)}
            </td>
          </tr>
          <tr>
            <td align="center" style="padding:8px 40px 8px;font-family:'Segoe UI',Arial,sans-serif;">
              ${welcomeActionButton(loginUrl, 'Giriş Yap', '#059669')}
            </td>
          </tr>
          <tr>
            <td style="padding:12px 40px;font-family:'Segoe UI',Arial,sans-serif;">
              <p style="margin:0;font-size:13px;line-height:1.55;color:#64748b;">İlk girişte lisans anahtarınızı doğrulayıp kalıcı şifrenizi belirlemeniz istenecektir.</p>
            </td>
          </tr>
          <tr>
            <td style="padding:8px 40px 32px;font-family:'Segoe UI',Arial,sans-serif;">
              <p style="margin:0 0 12px;font-size:13px;line-height:1.65;color:#475569;padding:12px 14px;background:#eff6ff;border:1px solid #bfdbfe;border-radius:8px;">Woontegra müşteri paneli şifreniz ile değil, bu e-postadaki Müvekkil Kasa giriş bilgileriyle giriş yapabilirsiniz. İlk girişten sonra şifrenizi değiştirmeniz önerilir.</p>
              <p style="margin:0;font-size:13px;line-height:1.6;color:#64748b;">Güvenliğiniz için giriş bilgilerinizi kimseyle paylaşmayın. Bu hesabı siz oluşturmadıysanız <a href="mailto:destek@woontegra.com" style="color:#2563eb;">destek@woontegra.com</a> adresine yazın.</p>
            </td>
          </tr>
          <tr>
            <td style="padding:20px 40px 28px;background:#f8fafc;border-top:1px solid #e2e8f0;font-family:'Segoe UI',Arial,sans-serif;">
              <p style="margin:0;font-size:12px;color:#94a3b8;text-align:center;">Woontegra Teknoloji Yazılım ve Dijital Hizmetler Ltd. Şti.</p>
              <p style="margin:4px 0 0;font-size:11px;color:#cbd5e1;text-align:center;">© ${year} Woontegra</p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`
}

function buildWelcomeEmailText(params: SendWelcomeActivationEmailParams): string {
  const loginUrl = getMkLoginUrl()
  const baslangic = formatDateTr(params.lisansBaslangic)
  const bitis = formatDateTr(params.lisansBitis)
  const ownerEmail = params.to.trim().toLowerCase()
  const licenseKeyLine = params.lisansAnahtari?.trim()
    ? `Lisans anahtarı: ${params.lisansAnahtari.trim()}`
    : null

  return [
    'WOONTEGRA — Müvekkil Kasa Defteri',
    '',
    'Müvekkil Kasa üyeliğiniz aktif edildi',
    '',
    `${params.buroAdi} için web tabanlı Müvekkil Kasa hesabınız hazır.`,
    'İlk girişte lisans anahtarınızı doğrulayıp kalıcı şifrenizi belirlemeniz istenecektir.',
    '',
    'Giriş bilgileri',
    `Müvekkil Kasa giriş adresi: ${loginUrl}`,
    `Kullanıcı adı: ${ownerEmail}`,
    `Geçici şifre: ${params.geciciSifre}`,
    ...(params.musteriNo?.trim() ? [`Müşteri No: ${params.musteriNo.trim()}`] : []),
    '',
    'Lisans bilgileri',
    `Büro: ${params.buroAdi}`,
    ...(licenseKeyLine ? [licenseKeyLine] : []),
    `Başlangıç tarihi: ${baslangic}`,
    `Bitiş tarihi: ${bitis}`,
    '',
    `Giriş: ${loginUrl}`,
    '',
    'Woontegra müşteri paneli şifreniz ile değil, bu e-postadaki Müvekkil Kasa giriş bilgileriyle giriş yapabilirsiniz.',
    '',
    'Destek: destek@woontegra.com',
    '',
    '—',
    'Woontegra Teknoloji Yazılım ve Dijital Hizmetler Ltd. Şti.',
    `© ${new Date().getFullYear()} Woontegra`,
  ].join('\n')
}

export type WelcomeActivationEmailResult = {
  sent: boolean
  error?: string
}

function describeWelcomeMailConfigError(cfg: ReturnType<typeof getResolvedMailTransport>): string {
  if (cfg.gmailUserMissing) {
    return 'GMAIL_APP_PASSWORD var ama GMAIL_USER/SMTP_USER/MAIL_USER eksik'
  }
  const hasGmailUser = !!(env.GMAIL_USER?.trim() || env.MAIL_USER?.trim() || env.SMTP_USER?.trim())
  const hasGmailPass = !!env.GMAIL_APP_PASSWORD?.trim()
  if (!hasGmailUser && !hasGmailPass) {
    return 'GMAIL_USER ve GMAIL_APP_PASSWORD (veya SMTP_HOST/SMTP_USER/SMTP_PASS) tanımlı değil'
  }
  if (!hasGmailUser) return 'GMAIL_USER eksik'
  if (!hasGmailPass) return 'GMAIL_APP_PASSWORD eksik'
  return cfg.missing.length ? `Mail taşıyıcı hazır değil: ${cfg.missing.join(', ')}` : 'SMTP not configured'
}

/**
 * Hoş geldiniz / aktivasyon e-postası gönderir.
 */
export async function sendWelcomeActivationEmail(
  params: SendWelcomeActivationEmailParams
): Promise<WelcomeActivationEmailResult> {
  const toMasked = maskEmail(params.to)
  console.info('[mail] Welcome activation mail attempt — recipient:', toMasked)

  const cfg = getResolvedMailTransport()
  const tx = getTransporter()
  const from = cfg.from ?? getMailFromAddress()
  const activationUrl = buildPasswordResetUrl(params.plainToken)

  if (!tx || !from) {
    const reason = describeWelcomeMailConfigError(cfg)
    if (allowMailDevConsoleFallback()) {
      console.info('[DEV ONLY] Activation link:', activationUrl)
      console.info('[mail] Welcome activation mail skipped (SMTP not configured, MAIL_DEV_CONSOLE_FALLBACK)')
      return { sent: true }
    }
    console.error('[mail] Welcome activation mail FAILED —', reason)
    return { sent: false, error: reason }
  }

  try {
    await tx.sendMail({
      from,
      to: params.to,
      subject: WELCOME_SUBJECT,
      text: buildWelcomeEmailText(params),
      html: buildWelcomeEmailHtml(params)
    })
    console.info('[mail] Welcome activation mail sent successfully — recipient:', toMasked)
    return { sent: true }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    console.error('[mail] Welcome activation mail FAILED — recipient:', toMasked, '— error:', msg)
    return { sent: false, error: msg }
  }
}

export { logMailConfigOnStartup } from './mail.config.js'

const RENEWAL_SUBJECT = 'Müvekkil Kasa Defteri — Lisansınız Yenilendi'

export type SendLicenseRenewalEmailParams = {
  to: string
  buroAdi: string
  lisansAnahtari: string | null
  previousEndDate: string
  newEndDate: string
  renewalDays: number
}

export type LicenseRenewalEmailResult = { sent: boolean; error?: string }

function buildRenewalEmailHtml(params: SendLicenseRenewalEmailParams): string {
  const prev = formatDateTr(params.previousEndDate)
  const next = formatDateTr(params.newEndDate)
  const keyLine = params.lisansAnahtari?.trim()
    ? `<strong style="color:#0f172a;">Lisans anahtarı:</strong> <code style="font-family:Consolas,monospace;font-size:13px;">${escapeHtml(params.lisansAnahtari.trim())}</code><br/>`
    : ''
  const year = new Date().getFullYear()

  return `<!DOCTYPE html>
<html lang="tr">
<head><meta charset="UTF-8" /><title>${RENEWAL_SUBJECT}</title></head>
<body style="margin:0;padding:24px;background:#f3f6fb;font-family:'Segoe UI',Arial,sans-serif;">
  <table role="presentation" width="100%" style="max-width:600px;margin:0 auto;background:#fff;border:1px solid #e2e8f0;border-radius:12px;">
    <tr><td style="padding:28px 32px;">
      <h1 style="margin:0 0 12px;font-size:20px;color:#0f172a;">Lisansınız Yenilendi</h1>
      <p style="margin:0 0 16px;font-size:15px;line-height:1.6;color:#334155;"><strong>${escapeHtml(params.buroAdi)}</strong> bürosu için Müvekkil Kasa Defteri lisans süreniz uzatıldı.</p>
      <p style="margin:0;font-size:14px;line-height:1.7;color:#475569;">
        ${keyLine}
        <strong>Eski bitiş:</strong> ${prev}<br/>
        <strong>Yeni bitiş:</strong> ${next}<br/>
        <strong>Yenilenen süre:</strong> ${params.renewalDays} gün
      </p>
      <p style="margin:20px 0 0;font-size:14px;color:#64748b;">Bizi tercih ettiğiniz için teşekkür ederiz.</p>
    </td></tr>
    <tr><td style="padding:16px 32px;background:#f8fafc;border-top:1px solid #e2e8f0;font-size:11px;color:#94a3b8;text-align:center;">© ${year} Woontegra</td></tr>
  </table>
</body>
</html>`
}

function buildRenewalEmailText(params: SendLicenseRenewalEmailParams): string {
  const prev = formatDateTr(params.previousEndDate)
  const next = formatDateTr(params.newEndDate)
  const keyLine = params.lisansAnahtari?.trim() ? `Lisans anahtarı: ${params.lisansAnahtari.trim()}\n` : ''
  return `Lisansınız Yenilendi

${params.buroAdi} bürosu için Müvekkil Kasa Defteri lisans süreniz uzatıldı.

${keyLine}Eski bitiş: ${prev}
Yeni bitiş: ${next}
Yenilenen süre: ${params.renewalDays} gün

Bizi tercih ettiğiniz için teşekkür ederiz.
`
}

export async function sendLicenseRenewalEmail(
  params: SendLicenseRenewalEmailParams
): Promise<LicenseRenewalEmailResult> {
  const toMasked = maskEmail(params.to)
  console.info('[mail] License renewal mail attempt — recipient:', toMasked)

  const cfg = getResolvedMailTransport()
  const tx = getTransporter()
  const from = cfg.from ?? getMailFromAddress()

  if (!tx || !from) {
    const reason = describeWelcomeMailConfigError(cfg)
    if (allowMailDevConsoleFallback()) {
      console.info('[DEV ONLY] Renewal mail skipped (SMTP not configured, MAIL_DEV_CONSOLE_FALLBACK)')
      return { sent: true }
    }
    console.error('[mail] License renewal mail FAILED —', reason)
    return { sent: false, error: reason }
  }

  try {
    await tx.sendMail({
      from,
      to: params.to,
      subject: RENEWAL_SUBJECT,
      text: buildRenewalEmailText(params),
      html: buildRenewalEmailHtml(params)
    })
    console.info('[mail] License renewal mail sent — recipient:', toMasked)
    return { sent: true }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    console.error('[mail] License renewal mail FAILED —', msg)
    return { sent: false, error: msg }
  }
}

export type SendLicenseExpiryReminderEmailParams = {
  to: string
  adSoyad: string
  buroAdi: string
  lisansBitisTarihi: string
  daysRemaining: 30 | 7 | 1
  renewalUrl: string
}

export type LicenseExpiryReminderEmailResult = { sent: boolean; error?: string }

function expiryReminderSubject(daysRemaining: 30 | 7 | 1): string {
  return `Müvekkil Kasa Defteri lisansınızın bitmesine ${daysRemaining} gün kaldı`
}

function expiryReminderButtonColor(daysRemaining: 30 | 7 | 1): string {
  if (daysRemaining === 1) return '#dc2626'
  if (daysRemaining === 7) return '#d97706'
  return '#2563eb'
}

function expiryReminderIntroTone(daysRemaining: 30 | 7 | 1): string {
  if (daysRemaining === 1) {
    return 'Lisansınızın süresi yarın sona erecek. Kesintisiz erişim için lütfen lisansınızı yenileyin.'
  }
  if (daysRemaining === 7) {
    return 'Lisansınızın süresi yakında dolacak. Mevcut hesabınızı ve verilerinizi korumak için yenilemenizi öneririz.'
  }
  return 'Lisansınızı süresi dolmadan yenileyerek mevcut hesabınızı ve verilerinizi kullanmaya kesintisiz devam edebilirsiniz.'
}

function buildExpiryReminderEmailHtml(params: SendLicenseExpiryReminderEmailParams): string {
  const bitis = formatDateTr(params.lisansBitisTarihi)
  const safeUrl = escapeHtml(params.renewalUrl)
  const year = new Date().getFullYear()
  const btnColor = expiryReminderButtonColor(params.daysRemaining)

  return `<!DOCTYPE html>
<html lang="tr">
<head><meta charset="UTF-8" /><title>${escapeHtml(expiryReminderSubject(params.daysRemaining))}</title></head>
<body style="margin:0;padding:0;width:100% !important;background-color:#f3f6fb;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#f3f6fb;">
    <tr><td align="center" style="padding:40px 16px;">
      <table role="presentation" width="600" cellspacing="0" cellpadding="0" border="0" style="max-width:600px;width:100%;background:#fff;border:1px solid #e2e8f0;border-radius:12px;overflow:hidden;">
        <tr><td style="padding:32px 40px 20px;font-family:'Segoe UI',Arial,sans-serif;">
          <p style="margin:0 0 4px;font-size:11px;font-weight:700;letter-spacing:0.14em;color:#64748b;text-transform:uppercase;">WOONTEGRA</p>
          <p style="margin:0;font-size:18px;font-weight:700;color:#0f172a;">Müvekkil Kasa Defteri</p>
        </td></tr>
        <tr><td style="padding:0 40px;"><hr style="border:none;border-top:1px solid #e2e8f0;margin:0;" /></td></tr>
        <tr><td style="padding:28px 40px 8px;font-family:'Segoe UI',Arial,sans-serif;">
          <h1 style="margin:0 0 12px;font-size:22px;font-weight:700;color:#0f172a;">Lisans bitiş hatırlatması</h1>
          <p style="margin:0 0 12px;font-size:15px;line-height:1.65;color:#334155;">Merhaba ${escapeHtml(params.adSoyad)},</p>
          <p style="margin:0;font-size:15px;line-height:1.65;color:#334155;"><strong>${escapeHtml(params.buroAdi)}</strong> bürosuna ait Müvekkil Kasa Defteri lisansınızın bitmesine <strong>${params.daysRemaining} gün</strong> kaldı.</p>
        </td></tr>
        <tr><td style="padding:12px 40px 8px;font-family:'Segoe UI',Arial,sans-serif;">
          ${welcomeInfoBox('Lisans bilgileri', [
            { label: 'Lisans bitiş tarihi', value: escapeHtml(bitis) },
            { label: 'Kalan süre', value: `${params.daysRemaining} gün` }
          ])}
          <p style="margin:0 0 16px;font-size:14px;line-height:1.65;color:#475569;">${escapeHtml(expiryReminderIntroTone(params.daysRemaining))}</p>
        </td></tr>
        <tr><td align="center" style="padding:8px 40px 24px;font-family:'Segoe UI',Arial,sans-serif;">
          ${welcomeActionButton(params.renewalUrl, 'Lisansı Yenile', btnColor)}
        </td></tr>
        <tr><td style="padding:0 40px 24px;font-family:'Segoe UI',Arial,sans-serif;">
          <p style="margin:0 0 8px;font-size:13px;color:#64748b;">Buton çalışmazsa bağlantı:</p>
          <p style="margin:0;font-size:12px;line-height:1.55;word-break:break-all;"><a href="${safeUrl}" style="color:#2563eb;">${safeUrl}</a></p>
          <p style="margin:16px 0 0;font-size:13px;line-height:1.6;color:#64748b;">Mevcut hesabınız ve verileriniz korunur; yeni hesap oluşturulmaz.</p>
        </td></tr>
        <tr><td style="padding:20px 40px 28px;background:#f8fafc;border-top:1px solid #e2e8f0;font-family:'Segoe UI',Arial,sans-serif;">
          <p style="margin:0 0 8px;font-size:12px;line-height:1.55;color:#94a3b8;text-align:center;">Bu e-posta Woontegra Teknoloji Yazılım ve Dijital Hizmetler Ltd. Şti. tarafından gönderilmiştir.</p>
          <p style="margin:0;font-size:11px;color:#cbd5e1;text-align:center;">© ${year} Woontegra</p>
        </td></tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`
}

function buildExpiryReminderEmailText(params: SendLicenseExpiryReminderEmailParams): string {
  const bitis = formatDateTr(params.lisansBitisTarihi)
  return [
    'WOONTEGRA — Müvekkil Kasa Defteri',
    '',
    expiryReminderSubject(params.daysRemaining),
    '',
    `Merhaba ${params.adSoyad},`,
    '',
    `${params.buroAdi} bürosuna ait Müvekkil Kasa Defteri lisansınızın bitmesine ${params.daysRemaining} gün kaldı.`,
    '',
    `Lisans bitiş tarihi: ${bitis}`,
    '',
    expiryReminderIntroTone(params.daysRemaining),
    '',
    'Lisansı yenile:',
    params.renewalUrl,
    '',
    'Mevcut hesabınız ve verileriniz korunur; yeni hesap oluşturulmaz.',
    '',
    '—',
    'Bu e-posta Woontegra Teknoloji Yazılım ve Dijital Hizmetler Ltd. Şti. tarafından gönderilmiştir.',
    `© ${new Date().getFullYear()} Woontegra`
  ].join('\n')
}

export async function sendLicenseExpiryReminderEmail(
  params: SendLicenseExpiryReminderEmailParams
): Promise<LicenseExpiryReminderEmailResult> {
  const toMasked = maskEmail(params.to)
  const subject = expiryReminderSubject(params.daysRemaining)
  console.info('[mail] License expiry reminder attempt — recipient:', toMasked, 'days:', params.daysRemaining)

  const cfg = getResolvedMailTransport()
  const tx = getTransporter()
  const from = cfg.from ?? getMailFromAddress()

  if (!tx || !from) {
    const reason = describeWelcomeMailConfigError(cfg)
    if (allowMailDevConsoleFallback()) {
      console.info('[DEV ONLY] Expiry reminder skipped (SMTP not configured, MAIL_DEV_CONSOLE_FALLBACK)')
      return { sent: false, error: 'smtp_not_configured_dev' }
    }
    console.error('[mail] License expiry reminder FAILED —', reason)
    return { sent: false, error: reason }
  }

  try {
    await tx.sendMail({
      from,
      to: params.to,
      subject,
      text: buildExpiryReminderEmailText(params),
      html: buildExpiryReminderEmailHtml(params)
    })
    console.info('[mail] License expiry reminder sent — recipient:', toMasked)
    return { sent: true }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    console.error('[mail] License expiry reminder FAILED —', msg)
    return { sent: false, error: msg }
  }
}

// ——— Platform Admin: WhatsApp mesaj paketi satın alma talebi ———

export type AdminWhatsAppPaketTalepMailParams = {
  buroAdi: string
  tenantId: string
  packageId: string
  paketLabel: string
  mesajAdedi: number
  fiyatTL: number
  /** Havale/EFT açıklaması — Meta WA template’e eklenmez. */
  paymentReference: string
  talepCreatedAt: string
  reviewUrl: string
  /** Test / override; yoksa getAdminNotificationEmail() */
  to?: string
}

export type AdminWhatsAppPaketTalepMailResult = {
  sent: boolean
  skipped?: boolean
  error?: string
  toMasked?: string
  subject?: string
}

export function buildAdminWhatsAppPaketTalepSubject(params: {
  buroAdi: string
  mesajAdedi: number
}): string {
  return `Yeni WhatsApp Mesaj Paketi Talebi – ${params.buroAdi} – ${params.mesajAdedi.toLocaleString('tr-TR')} Mesaj`
}

function formatDateTimeTr(iso: string): string {
  try {
    return new Date(iso).toLocaleString('tr-TR', {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    })
  } catch {
    return iso
  }
}

export function buildAdminWhatsAppPaketTalepEmailHtml(
  params: AdminWhatsAppPaketTalepMailParams
): string {
  const subject = buildAdminWhatsAppPaketTalepSubject(params)
  const tarih = formatDateTimeTr(params.talepCreatedAt)
  const fiyat = `${params.fiyatTL.toLocaleString('tr-TR')} TL`
  const year = new Date().getFullYear()

  return `<!DOCTYPE html>
<html lang="tr" xmlns="http://www.w3.org/1999/xhtml">
<head>
  <meta http-equiv="Content-Type" content="text/html; charset=UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(subject)}</title>
</head>
<body style="margin:0;padding:0;width:100% !important;background-color:#f3f6fb;-webkit-text-size-adjust:100%;-ms-text-size-adjust:100%;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#f3f6fb;margin:0;padding:0;width:100%;">
    <tr>
      <td align="center" style="padding:40px 16px;">
        <table role="presentation" width="600" cellspacing="0" cellpadding="0" border="0" style="width:100%;max-width:600px;background-color:#ffffff;border:1px solid #e2e8f0;border-radius:12px;box-shadow:0 4px 24px rgba(15,23,42,0.08);overflow:hidden;">
          <tr>
            <td style="padding:32px 40px 24px 40px;font-family:'Segoe UI',Arial,Helvetica,sans-serif;">
              <p style="margin:0 0 4px;font-size:11px;font-weight:700;letter-spacing:0.14em;color:#64748b;text-transform:uppercase;">WOONTEGRA</p>
              <p style="margin:0;font-size:18px;font-weight:700;color:#0f172a;line-height:1.3;">Müvekkil Kasa Defteri</p>
            </td>
          </tr>
          <tr>
            <td style="padding:0 40px;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
                <tr><td style="border-top:1px solid #e2e8f0;font-size:0;line-height:0;">&nbsp;</td></tr>
              </table>
            </td>
          </tr>
          <tr>
            <td style="padding:28px 40px 8px 40px;font-family:'Segoe UI',Arial,Helvetica,sans-serif;">
              <h1 style="margin:0 0 12px;font-size:22px;font-weight:700;color:#0f172a;line-height:1.35;">Yeni WhatsApp Mesaj Paketi Talebi</h1>
              <p style="margin:0;font-size:15px;line-height:1.65;color:#334155;">Bir büro ek mesaj paketi satın alma talebi oluşturdu. Ödeme doğrulandıktan sonra Platform Admin panelinden onaylayabilirsiniz.</p>
            </td>
          </tr>
          <tr>
            <td style="padding:20px 40px 8px 40px;font-family:'Segoe UI',Arial,Helvetica,sans-serif;">
              ${welcomeInfoBox('Talep özeti', [
                { label: 'Büro adı', value: escapeHtml(params.buroAdi) },
                { label: 'Tenant / Büro ID', value: escapeHtml(params.tenantId), mono: true },
                { label: 'Paket', value: escapeHtml(params.paketLabel) },
                { label: 'Mesaj adedi', value: escapeHtml(params.mesajAdedi.toLocaleString('tr-TR')) },
                { label: 'Fiyat', value: escapeHtml(fiyat) },
                {
                  label: 'Ödeme referansı',
                  value: escapeHtml(params.paymentReference),
                  mono: true
                },
                { label: 'Talep tarihi', value: escapeHtml(tarih) },
                { label: 'Durum', value: 'Bekliyor' }
              ])}
            </td>
          </tr>
          <tr>
            <td align="center" style="padding:12px 40px 28px 40px;font-family:'Segoe UI',Arial,Helvetica,sans-serif;">
              ${welcomeActionButton(params.reviewUrl, 'Talebi İncele', '#2563eb')}
            </td>
          </tr>
          <tr>
            <td style="padding:0 40px 28px 40px;font-family:'Segoe UI',Arial,Helvetica,sans-serif;">
              <p style="margin:0;font-size:12px;line-height:1.55;color:#94a3b8;">Bu e-posta Platform Admin bildirimi olarak gönderilmiştir. Bağlantı yalnızca admin oturumu ile açılır.</p>
              <p style="margin:12px 0 0;font-size:12px;color:#94a3b8;">© ${year} Woontegra</p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`
}

export function buildAdminWhatsAppPaketTalepEmailText(
  params: AdminWhatsAppPaketTalepMailParams
): string {
  const subject = buildAdminWhatsAppPaketTalepSubject(params)
  const tarih = formatDateTimeTr(params.talepCreatedAt)
  return [
    'WOONTEGRA — Müvekkil Kasa Defteri',
    '',
    subject,
    '',
    `Büro adı: ${params.buroAdi}`,
    `Tenant / Büro ID: ${params.tenantId}`,
    `Paket: ${params.paketLabel}`,
    `Mesaj adedi: ${params.mesajAdedi.toLocaleString('tr-TR')}`,
    `Fiyat: ${params.fiyatTL.toLocaleString('tr-TR')} TL`,
    `Ödeme referansı: ${params.paymentReference}`,
    `Talep tarihi: ${tarih}`,
    'Durum: Bekliyor',
    '',
    'Talebi İncele:',
    params.reviewUrl,
    '',
    '—',
    `© ${new Date().getFullYear()} Woontegra`
  ].join('\n')
}

/**
 * Platform Admin’e yeni WhatsApp paket talebi bildirimi.
 * Alıcı yoksa / SMTP yoksa sent:false döner; throw etmez.
 */
export async function sendAdminWhatsAppPaketTalepEmail(
  params: Omit<AdminWhatsAppPaketTalepMailParams, 'reviewUrl' | 'to'> & {
    reviewUrl?: string
    to?: string
  }
): Promise<AdminWhatsAppPaketTalepMailResult> {
  const to = (params.to?.trim() || getAdminNotificationEmail() || '').trim()
  const reviewUrl = params.reviewUrl?.trim() || getAdminWhatsAppPaketTalepleriUrl()
  const full: AdminWhatsAppPaketTalepMailParams = { ...params, to, reviewUrl }
  const subject = buildAdminWhatsAppPaketTalepSubject(full)
  const toMasked = to ? maskEmail(to) : undefined

  if (!to) {
    console.warn('[mail] Admin WhatsApp paket talep bildirimi atlandı — alıcı yok (ADMIN_NOTIFICATION_EMAIL)')
    return { sent: false, skipped: true, error: 'admin_notification_email_missing', subject }
  }

  console.info('[mail] Admin WhatsApp paket talep bildirimi attempt — recipient:', toMasked)

  const cfg = getResolvedMailTransport()
  const tx = getTransporter()
  const from = cfg.from ?? getMailFromAddress()

  if (!tx || !from) {
    const reason = describeWelcomeMailConfigError(cfg)
    if (allowMailDevConsoleFallback()) {
      console.info('[DEV ONLY] Admin WhatsApp paket talep mail (SMTP yok):', {
        to: toMasked,
        subject,
        reviewUrl,
        buroAdi: full.buroAdi,
        mesajAdedi: full.mesajAdedi,
        fiyatTL: full.fiyatTL
      })
      return { sent: false, skipped: true, error: 'smtp_not_configured_dev', toMasked, subject }
    }
    console.error('[mail] Admin WhatsApp paket talep bildirimi FAILED —', reason)
    return { sent: false, error: reason, toMasked, subject }
  }

  try {
    await tx.sendMail({
      from,
      to,
      subject,
      text: buildAdminWhatsAppPaketTalepEmailText(full),
      html: buildAdminWhatsAppPaketTalepEmailHtml(full)
    })
    console.info('[mail] Admin WhatsApp paket talep bildirimi sent — recipient:', toMasked)
    return { sent: true, toMasked, subject }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    console.error('[mail] Admin WhatsApp paket talep bildirimi FAILED —', msg)
    return { sent: false, error: msg, toMasked, subject }
  }
}

/** Yeni Kasa Asistanı kredi paketi talebi → Platform Admin e-postası. Hata talebi bozmaz. */
export async function sendAdminAsistanPaketTalepEmail(params: {
  buroAdi: string
  krediAdedi: number
  fiyatTL: number
  paymentReference: string
  talepCreatedAt: string
}): Promise<{ sent: boolean; error?: string }> {
  const to = (getAdminNotificationEmail() || '').trim()
  if (!to) {
    console.warn('[mail] Admin asistan paket talep bildirimi atlandı — alıcı yok (ADMIN_NOTIFICATION_EMAIL)')
    return { sent: false, error: 'admin_notification_email_missing' }
  }
  const reviewUrl = `${getFrontendBaseUrl().replace(/\/$/, '')}/admin/asistan-kredi-talepleri`
  const subject = `Yeni Asistan Kredi Paketi Talebi – ${params.buroAdi} – ${params.krediAdedi.toLocaleString('tr-TR')} Kredi`
  const satirlar = [
    `Büro: ${params.buroAdi}`,
    `Paket: ${params.krediAdedi.toLocaleString('tr-TR')} asistan kredisi`,
    `Tutar: ${params.fiyatTL.toLocaleString('tr-TR')} TL (KDV dahil)`,
    `Ödeme referansı: ${params.paymentReference}`,
    `Talep tarihi: ${formatDateTimeTr(params.talepCreatedAt)}`,
    '',
    'Ödeme hesabınıza geçtikten sonra talebi onaylayın:',
    reviewUrl
  ]
  const cfg = getResolvedMailTransport()
  const tx = getTransporter()
  const from = cfg.from ?? getMailFromAddress()
  if (!tx || !from) {
    if (allowMailDevConsoleFallback()) {
      console.info('[DEV ONLY] Admin asistan paket talep mail (SMTP yok):', { subject })
      return { sent: false, error: 'smtp_not_configured_dev' }
    }
    console.error('[mail] Admin asistan paket talep bildirimi FAILED — SMTP yapılandırılmamış')
    return { sent: false, error: 'smtp_not_configured' }
  }
  const esc = (v: string) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  try {
    await tx.sendMail({
      from,
      to,
      subject,
      text: satirlar.join('\n'),
      html: `<div style="font-family:Arial,sans-serif;font-size:14px;line-height:1.6">${satirlar
        .map((l) => (l === reviewUrl ? `<a href="${esc(l)}">Talepleri aç</a>` : esc(l)))
        .join('<br>')}</div>`
    })
    console.info('[mail] Admin asistan paket talep bildirimi sent — recipient:', maskEmail(to))
    return { sent: true }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    console.error('[mail] Admin asistan paket talep bildirimi FAILED —', msg)
    return { sent: false, error: msg }
  }
}
