import { Router } from 'express'
import { authRouter } from '../auth/auth.routes.js'
import { authMobileRouter } from '../auth/authMobile.routes.js'
import { loadAuthContext } from '../middleware/loadAuthContext.js'
import { requireAuth } from '../middleware/requireAuth.js'
import { tenantContext } from '../middleware/tenantContext.js'
import { muvekkillerRouter } from '../muvekkil/muvekkil.routes.js'
import { dosyalarRouter } from '../dosya/dosya.routes.js'
import { kasaHareketleriRouter } from '../kasa/kasa.routes.js'
import { vekaletTaksitleriRouter } from '../vekalet/vekaletTaksit.routes.js'
import { vekaletTaksitOdemeleriRouter } from '../vekalet/vekaletTaksitOdeme.routes.js'
import { ofisKasasiRouter } from '../ofisKasa/ofisKasa.routes.js'
import { dashboardRouter } from '../dashboard/dashboard.routes.js'
import { smmRouter } from '../smm/smm.routes.js'
import { desktopImportRouter } from '../import/desktopImport.routes.js'
import { usersRouter } from '../users/users.routes.js'
import { licenseRouter } from '../license/license.routes.js'
import { icraTahsilatRouter } from '../icraTahsilat/icraTahsilat.routes.js'
import { primRouter } from '../prim/prim.routes.js'
import { primPersonelRouter } from '../primPersonel/primPersonel.routes.js'
import { reportsRouter } from '../reports/reports.routes.js'
import { maliKontrolRouter } from '../maliKontrol/maliKontrol.routes.js'
import { tahsilatMerkeziRouter } from '../tahsilatMerkezi/tahsilatMerkezi.routes.js'
import { tahsilatBildirimRouter } from '../tahsilatBildirim/tahsilatBildirim.routes.js'
import { whatsappWebhookRouter } from '../tahsilatBildirim/webhook.routes.js'
import { whatsappBaglantiRouter } from '../tahsilatBildirim/connection.routes.js'
import { whatsappMesajKrediRouter } from '../tahsilatBildirim/whatsappMesajKredi.routes.js'
import { tenantRouter } from '../tenant/tenant.routes.js'
import { auditRouter } from '../audit/audit.routes.js'
import { meHandler } from './me.js'
import { adminRouter } from '../admin/admin.routes.js'
import { woontegraWebsiteProvisionRouter } from '../integrations/woontegraWebsite/woontegraWebsiteProvision.routes.js'
import { randevularRouter } from '../randevu/randevu.routes.js'
import { kurlarRouter } from '../kurlar/kurlar.routes.js'
import { finansKalemleriRouter } from '../finansKalemi/finansKalemi.routes.js'
import { mobilSurumRouter } from '../mobil/mobilSurum.routes.js'
import { asistanRouter } from '../asistan/asistan.routes.js'

export const apiV1Router = Router()

apiV1Router.use('/admin', adminRouter)
apiV1Router.use('/integrations/woontegra-website', woontegraWebsiteProvisionRouter)
apiV1Router.use('/integrations/whatsapp', whatsappWebhookRouter)
apiV1Router.use('/mobil', mobilSurumRouter)
apiV1Router.use(tenantContext)
apiV1Router.use('/auth', authRouter)
apiV1Router.use('/auth/mobile', authMobileRouter)
apiV1Router.use('/muvekkiller', muvekkillerRouter)
apiV1Router.use('/randevular', randevularRouter)
apiV1Router.use('/dosyalar', dosyalarRouter)
apiV1Router.use('/kasa-hareketleri', kasaHareketleriRouter)
apiV1Router.use('/vekalet-taksitleri', vekaletTaksitleriRouter)
apiV1Router.use('/vekalet-taksit-odemeleri', vekaletTaksitOdemeleriRouter)
apiV1Router.use('/kurlar', kurlarRouter)
apiV1Router.use('/ofis-kasasi', ofisKasasiRouter)
apiV1Router.use('/icra-tahsilat', icraTahsilatRouter)
apiV1Router.use('/prim', primRouter)
apiV1Router.use('/prim-personel', primPersonelRouter)
apiV1Router.use('/reports', reportsRouter)
apiV1Router.use('/mali-kontrol', maliKontrolRouter)
apiV1Router.use('/tahsilat-merkezi', tahsilatMerkeziRouter)
apiV1Router.use('/tahsilat-bildirim', tahsilatBildirimRouter)
apiV1Router.use('/tahsilat-bildirim/whatsapp-baglanti', whatsappBaglantiRouter)
apiV1Router.use('/whatsapp-baglanti', whatsappBaglantiRouter)
apiV1Router.use('/whatsapp-mesaj-kredisi', whatsappMesajKrediRouter)
apiV1Router.use('/dashboard', dashboardRouter)
apiV1Router.use('/smm', smmRouter)
apiV1Router.use('/import/desktop', desktopImportRouter)
apiV1Router.use('/users', usersRouter)
apiV1Router.use('/license', licenseRouter)
apiV1Router.use('/tenant', tenantRouter)
apiV1Router.use('/finans-kalemleri', finansKalemleriRouter)
apiV1Router.use('/asistan', asistanRouter)

apiV1Router.get('/me', requireAuth, loadAuthContext, meHandler)

apiV1Router.use('/audit', auditRouter)
