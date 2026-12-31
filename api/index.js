import 'dotenv/config';
import express from 'express';
import bodyParser from 'body-parser';
import mongoose from 'mongoose';
import cors from 'cors';
import http from 'http';
import { Server } from 'socket.io';
import jwt from 'jsonwebtoken';
import multer from 'multer';
import { v2 as cloudinary } from 'cloudinary';
import admin from 'firebase-admin';
import { createRequire } from 'module';
import nodemailer from 'nodemailer';
import bcrypt from 'bcrypt';
import crypto from 'crypto';

import User from './models/user.js';
import MessageModel from './models/message.js';
import eventRoutes from './routes/events.js';

const require = createRequire(import.meta.url);

const getServiceAccount = () => {
  if (process.env.FIREBASE_SERVICE_ACCOUNT_JSON) {
    try {
      return JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON);
    } catch (err) {
      throw new Error(`Invalid FIREBASE_SERVICE_ACCOUNT_JSON: ${err.message}`);
    }
  }
  return require('./matchly-b3674-firebase-adminsdk-fbsvc-2e6a0f7e51.json');
};

admin.initializeApp({
  credential: admin.credential.cert(getServiceAccount()),
});

if (
  process.env.CLOUDINARY_CLOUD_NAME &&
  process.env.CLOUDINARY_API_KEY &&
  process.env.CLOUDINARY_API_SECRET
) {
  cloudinary.config({
    cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
    api_key: process.env.CLOUDINARY_API_KEY,
    api_secret: process.env.CLOUDINARY_API_SECRET,
  });
} else {
  console.warn('Внимание: Липсват CLOUDINARY_* променливи в средата. Качването на снимки няма да работи.');
}

const buildIdFilter = (idValue) => {
  const str = String(idValue || '').trim();
  if (mongoose.Types.ObjectId.isValid(str)) {
    return { $in: [str, new mongoose.Types.ObjectId(str)] };
  }
  return str;
};

const getLastReadTimestamp = (userDoc, otherUserId) => {
  if (!userDoc?.chatLastReadAt || !otherUserId) return 0;
  const key = String(otherUserId);
  const rawVal =
    userDoc.chatLastReadAt instanceof Map
      ? userDoc.chatLastReadAt.get(key)
      : userDoc.chatLastReadAt?.[key];
  if (!rawVal) return 0;
  const time = new Date(rawVal).getTime();
  return Number.isNaN(time) ? 0 : time;
};

// Huawei Push Kit (HMS) token кеш и изпращане
let cachedHmsAccessToken = null;
let hmsTokenExpiresAt = 0;

const getHuaweiAccessToken = async () => {
  const clientId = process.env.HUAWEI_CLIENT_ID?.trim();
  const clientSecret = process.env.HUAWEI_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) return null;

  const now = Date.now();
  if (cachedHmsAccessToken && now < hmsTokenExpiresAt - 60000) {
    return cachedHmsAccessToken;
  }

  const params = new URLSearchParams({
    grant_type: 'client_credentials',
    client_id: clientId,
    client_secret: clientSecret,
  });

  const response = await fetch('https://oauth-login.cloud.huawei.com/oauth2/v3/token', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: params.toString(),
  });

  if (!response.ok) {
    const errText = await response.text();
    throw new Error(`Huawei OAuth2 (${response.status}): ${errText}`);
  }

  const data = await response.json();
  if (!data?.access_token) {
    throw new Error('Huawei OAuth2 не върна access_token');
  }

  cachedHmsAccessToken = data.access_token;
  hmsTokenExpiresAt = now + (Number(data.expires_in) || 3600) * 1000;
  return cachedHmsAccessToken;
};

const sendHuaweiPushNotification = async ({ hmsToken, receiverId, payloadData }) => {
  const appId = process.env.HUAWEI_APP_ID?.trim();
  if (!hmsToken || !appId) return;

  try {
    const accessToken = await getHuaweiAccessToken();
    if (!accessToken) return;

    const response = await fetch(
      `https://push-api.cloud.huawei.com/v1/${encodeURIComponent(appId)}/messages:send`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          validate_only: false,
          message: {
            data: JSON.stringify(payloadData),
            token: [String(hmsToken)],
            android: {
              urgency: 'HIGH',
              notification: {
                title: payloadData.title,
                body: payloadData.body,
                channel_id: payloadData.channelId || 'chat_messages',
                click_action: {
                  type: 1,
                  intent:
                    'intent:#Intent;action=android.intent.action.MAIN;category=android.intent.category.LAUNCHER;end',
                },
              },
            },
          },
        }),
      }
    );

    const result = await response.json().catch(() => ({}));
    const hmsCode = String(result?.code || '');

    if (!response.ok || (hmsCode && hmsCode !== '80000000')) {
      const isInvalidHmsToken =
        hmsCode === '80100003' ||
        hmsCode === '80200001' ||
        String(result?.msg || '').toLowerCase().includes('token');

      if (isInvalidHmsToken && receiverId) {
        await User.findByIdAndUpdate(receiverId, {
          $unset: { hmsToken: '' },
        }).catch(() => {});
        console.log(`Изчистен невалиден HMS токен за потребител: ${receiverId}`);
      }

      console.log('Грешка при пращане на HMS известие:', hmsCode, result?.msg || response.status);
    }
  } catch (error) {
    console.log('Грешка при пращане на HMS известие:', error.message);
  }
};

// Изпраща data payload към FCM (и HMS ако има hmsToken)
const sendPushNotification = async ({ senderId, receiverId, messageId }) => {
  try {
    if (!receiverId) return;

    const [sender, receiver] = await Promise.all([
      senderId ? User.findById(senderId).select('firstName name') : null,
      User.findById(receiverId).select('fcmToken hmsToken'),
    ]);

    if (!receiver?.fcmToken && !receiver?.hmsToken) return;

    const senderName = sender?.firstName || sender?.name || 'Потребител';
    const title = String(senderName);
    const body = 'Имате непрочетено съобщение. Натиснете, за да отворите чата.';

    const payloadData = {
      title,
      body,
      channelId: 'chat_messages',
      senderId: String(senderId || ''),
      receiverId: String(receiverId),
      messageId: String(messageId || ''),
    };

    if (receiver?.fcmToken) {
      try {
        await admin.messaging().send({
          token: receiver.fcmToken,
          android: {
            priority: 'high',
          },
          data: payloadData,
        });
      } catch (error) {
        const errCode = error?.code || error?.errorInfo?.code || '';
        const errMsg = String(error?.message || '');
        const isUnregistered =
          errCode === 'messaging/registration-token-not-registered' ||
          errMsg.includes('NotRegistered') ||
          errMsg.includes('registration-token-not-registered');

        if (isUnregistered && receiverId) {
          await User.findByIdAndUpdate(receiverId, {
            $unset: { fcmToken: '' },
          }).catch(() => {});
          console.log(`Изчистен невалиден FCM токен за потребител: ${receiverId}`);
        }

        console.log('Грешка при пращане на FCM известие:', error.message);
      }
    }

    if (receiver?.hmsToken) {
      await sendHuaweiPushNotification({
        hmsToken: receiver.hmsToken,
        receiverId,
        payloadData,
      });
    }
  } catch (error) {
    console.log('Грешка при подготовка на push известие:', error.message);
  }
};

const shuffleArray = (items) => {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
};

const buildGenderPreferenceFilter = (user) => {
  const prefs = Array.isArray(user?.datingPreferences)
    ? user.datingPreferences.filter(Boolean)
    : [];

  if (prefs.length > 0) {
    if (prefs.includes('Everyone')) {
      return {};
    }
    return { gender: { $in: prefs } };
  }

  if (user?.gender === 'Men') return { gender: 'Women' };
  if (user?.gender === 'Women') return { gender: 'Men' };
  return {};
};

const app = express();
const port = process.env.PORT || 3000;
const mongoUri = process.env.MONGODB_URI;
const jwtSecret = process.env.JWT_SECRET;

if (!mongoUri) {
  console.error('Критична грешка: Липсва MONGODB_URI в променливите на средата (.env / Render).');
  process.exit(1);
}

if (!jwtSecret) {
  console.warn('Внимание: Липсва JWT_SECRET в променливите на средата. Задай силен ключ в .env и Render.');
}

app.use(cors());
app.use(bodyParser.urlencoded({ extended: false }));
app.use(bodyParser.json());
app.use(express.json());

app.use('/api/events', eventRoutes);

const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: '*',
  },
});

// Лимит до 10 MB след компресия на клиента
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_UPLOAD_BYTES },
});

/**
 * Проверява буфера на снимката за голота, сексуално съдържание, оръжие или насилие.
 * Връща { allowed: true } или { allowed: false, reason: '...' }.
 */
/**
 * Проверява буфера на снимката за явно сексуално съдържание, оръжие или насилие,
 * като пропуска нормални снимки (включително по бански за жени и мъже).
 * Връща { allowed: true } или { allowed: false, reason: '...' }.
 */
const moderateImageBuffer = async (fileBuffer, mimeType) => {
  if (process.env.IMAGE_MODERATION_ENABLED !== 'true') {
    console.log('[MODERATION] Пропуснато: IMAGE_MODERATION_ENABLED не е "true".');
    return { allowed: true };
  }

  const apiUser =
    process.env.SIGHTENGINE_API_USER?.trim() ||
    process.env.IMAGE_MODERATION_URL?.trim();
  const apiSecret =
    process.env.SIGHTENGINE_API_SECRET?.trim() ||
    process.env.IMAGE_MODERATION_API_KEY?.trim();

  if (!apiUser || !apiSecret) {
    console.warn('[MODERATION] Липсват SIGHTENGINE_API_USER или SIGHTENGINE_API_SECRET.');
    return { allowed: true };
  }

  try {
    const formData = new FormData();
    const blob = new Blob([fileBuffer], { type: mimeType || 'image/jpeg' });
    formData.append('media', blob, 'upload.jpg');
    formData.append('models', 'nudity-2.1,weapon,gore-2.0');
    formData.append('api_user', apiUser);
    formData.append('api_secret', apiSecret);

    const response = await fetch('https://api.sightengine.com/1.0/check.json', {
      method: 'POST',
      body: formData,
    });

    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      console.warn(`[MODERATION] Sightengine HTTP ${response.status} — пропускаме проверката:`, errText);
      return { allowed: true };
    }

    const data = await response.json().catch(() => null);
    console.log('[MODERATION RESULT]', JSON.stringify(data));

    if (!data || data.status !== 'success') {
      console.warn('[MODERATION] Неуспешен отговор от Sightengine — пропускаме проверката:', data);
      return { allowed: true };
    }

    const nudity = data.nudity || {};
    const sexualActivity = nudity.sexual_activity ?? 0;
    const sexualDisplay = nudity.sexual_display ?? 0;
    const erotica = nudity.erotica ?? 0;
    const verySuggestive = nudity.very_suggestive ?? 0;
    const suggestive = nudity.suggestive ?? 0;
    const rawNudity = nudity.raw ?? 0;

    // По-умерени прагове, за да минават снимки по бански (жени и мъже)
    const hasExplicitNudity =
      sexualActivity > 0.55 ||
      sexualDisplay > 0.55 ||
      erotica > 0.78 ||
      verySuggestive > 0.88 ||
      rawNudity > 0.85 ||
      suggestive > 0.96;

    const weaponScore = data.weapon?.classes
      ? Math.max(
          data.weapon.classes.firearm ?? 0,
          data.weapon.classes.knife ?? 0
        )
      : 0;
    const hasWeapon = weaponScore > 0.65;

    const hasGore = (data.gore?.prob ?? 0) > 0.6;

    if (hasExplicitNudity || hasWeapon || hasGore) {
      console.log('[MODERATION BLOCKED]', {
        sexualActivity,
        sexualDisplay,
        erotica,
        verySuggestive,
        suggestive,
        rawNudity,
        weaponScore,
        goreProb: data.gore?.prob ?? 0,
      });
      return {
        allowed: false,
        reason: 'Снимката съдържа неподходящо съдържание (голота, насилие или оръжие).',
      };
    }

    return { allowed: true };
  } catch (err) {
    console.warn('[MODERATION] Грешка при заявка към Sightengine — пропускаме проверката:', err.message);
    return { allowed: true };
  }
};
mongoose
  .connect(mongoUri)
  .then(() => {
    console.log('Connected to MongoDB');
  })
  .catch((error) => {
    console.log('Error connecting to MongoDB', error);
  });

const generateToken = (user) => {
  const payload = {
    userId: user._id,
    email: user.email,
  };
  return jwt.sign(payload, jwtSecret || 'fallback-dev-secret-change-me', { expiresIn: '7d' });
};

app.post('/save-fcm-token', async (req, res) => {
  try {
    const { userId, fcmToken } = req.body;
    if (!userId || !fcmToken) {
      return res.status(400).json({ message: 'Липсват userId или fcmToken' });
    }

    await User.findByIdAndUpdate(userId, {
      $set: { fcmToken },
    });

    return res.status(200).json({ message: 'FCM токенът е запазен успешно' });
  } catch (error) {
    console.error('Грешка при запис на FCM токен:', error);
    return res.status(500).json({ message: 'Грешка на сървъра', error: error.message });
  }
});

app.post('/save-hms-token', async (req, res) => {
  try {
    const { userId, hmsToken } = req.body;
    if (!userId || !hmsToken) {
      return res.status(400).json({ message: 'Липсват userId или hmsToken' });
    }

    await User.findByIdAndUpdate(userId, {
      $set: { hmsToken },
    });

    return res.status(200).json({ message: 'HMS токенът е запазен успешно' });
  } catch (error) {
    console.error('Грешка при запис на HMS токен:', error);
    return res.status(500).json({ message: 'Грешка на сървъра', error: error.message });
  }
});

app.get('/unread-summary/:userId', async (req, res) => {
  try {
    const { userId } = req.params;
    if (!userId) {
      return res.status(400).json({ message: 'Липсва userId' });
    }

    const userDoc = await User.findById(userId).select('chatLastReadAt');
    const unreadMessages = await MessageModel.find({
      receiverId: buildIdFilter(userId),
      status: { $ne: 'read' },
    }).sort({ timestamp: -1, createdAt: -1 });

    const filteredUnread = unreadMessages.filter((msg) => {
      const sId = msg?.senderId?._id ? msg.senderId._id.toString() : String(msg.senderId || '');
      if (!sId) return false;
      const msgTime = new Date(msg.timestamp || msg.createdAt || 0).getTime();
      const lastReadTime = getLastReadTimestamp(userDoc, sId);
      return msgTime > lastReadTime;
    });

    const senderIds = Array.from(
      new Set(
        filteredUnread
          .map((msg) => (msg?.senderId?._id ? msg.senderId._id.toString() : String(msg.senderId || '')))
          .filter(Boolean)
      )
    );

    const users = await User.find({ _id: { $in: senderIds } }).select('firstName name');
    const userNameMap = new Map();
    for (const u of users) {
      const name = String(u.firstName || u.name || '').trim();
      if (name) {
        userNameMap.set(u._id.toString(), name);
      }
    }

    const bySenderMap = new Map();
    for (const msg of filteredUnread) {
      const sId = msg?.senderId?._id ? msg.senderId._id.toString() : String(msg.senderId || '');
      if (!sId) continue;

      const senderName = userNameMap.get(sId) || null;
      if (!bySenderMap.has(sId)) {
        bySenderMap.set(sId, {
          senderId: sId,
          senderName,
          unreadCount: 1,
          lastMessageAt: msg.timestamp || msg.createdAt || null,
        });
      } else {
        bySenderMap.get(sId).unreadCount += 1;
      }
    }

    return res.status(200).json({
      totalUnread: filteredUnread.length,
      senders: Array.from(bySenderMap.values()),
    });
  } catch (error) {
    console.error('Грешка в /unread-summary:', error);
    return res.status(500).json({ message: 'Грешка на сървъра' });
  }
});

app.post('/upload', (req, res) => {
  upload.single('image')(req, res, async (multerErr) => {
    try {
      if (multerErr) {
        if (multerErr.code === 'LIMIT_FILE_SIZE') {
          return res.status(400).json({
            message: 'Снимката надвишава максималния размер от 10 MB.',
          });
        }
        return res.status(400).json({
          message: multerErr.message || 'Невалиден файл за качване.',
        });
      }

      if (!req.file) {
        return res.status(400).json({ message: 'Липсва файл за качване' });
      }

      if (!String(req.file.mimetype || '').startsWith('image/')) {
        return res.status(400).json({ message: 'Позволени са само изображения.' });
      }

      const moderation = await moderateImageBuffer(req.file.buffer, req.file.mimetype);
      if (!moderation.allowed) {
        return res.status(400).json({
          message: moderation.reason || 'Снимката не отговаря на правилата на приложението.',
        });
      }

      const result = await new Promise((resolve, reject) => {
        const stream = cloudinary.uploader.upload_stream(
          { folder: 'sparkmate/users' },
          (error, uploadResult) => {
            if (error) return reject(error);
            resolve(uploadResult);
          }
        );
        stream.end(req.file.buffer);
      });

      return res.status(200).json({ url: result.secure_url });
    } catch (error) {
      console.error('Грешка при качване / модерация на снимка:', error);
      return res.status(500).json({
        message: 'Неуспешно качване на снимката',
        error: error.message,
      });
    }
  });
});

app.get('/users/:userId', async (req, res) => {
  try {
    const { userId } = req.params;
    let user = await User.findById(userId);
    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }

    const now = Date.now();
    const today = new Date().toDateString();
    const cooldownEnd = user.extraCooldownEndTime ? Number(user.extraCooldownEndTime) : null;
    const hasActiveCooldown = cooldownEnd && !Number.isNaN(cooldownEnd) && now < cooldownEnd;
    const cooldownExpired = cooldownEnd && !Number.isNaN(cooldownEnd) && now >= cooldownEnd;
    const isNewDayForExtra =
      Boolean(user.lastExtraMatchDate) &&
      user.lastExtraMatchDate !== today &&
      !hasActiveCooldown;

    if (cooldownExpired || isNewDayForExtra) {
      user = await User.findByIdAndUpdate(
        userId,
        {
          $set: {
            extraMatchesUnlocked: 0,
            extraMatches: [],
            extraCooldownEndTime: null,
            lastExtraMatchDate: today,
          },
        },
        { new: true }
      );
    }

    if (user.lastZitoraTossDate !== today && (user.zitoraTossCount || 0) !== 0) {
      user = await User.findByIdAndUpdate(
        userId,
        {
          $set: {
            zitoraTossCount: 0,
            lastZitoraTossDate: today,
          },
        },
        { new: true }
      );
    }

    return res.status(200).json({ user });
  } catch (error) {
    return res.status(500).json({ message: 'Error fetching the user details' });
  }
});

app.put('/update-age-range', async (req, res) => {
  try {
    const { userId, minAge, maxAge } = req.body;
    const updatedUser = await User.findByIdAndUpdate(
      userId,
      { ageRange: { min: minAge, max: maxAge } },
      { new: true }
    );
    if (!updatedUser) {
      return res.status(404).json({ message: 'User not found' });
    }
    return res.status(200).json({ message: 'Age range updated successfully', updatedUser });
  } catch (error) {
    return res.status(500).json({ message: 'Internal server error', error });
  }
});

const mailTransporter =
  process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS
    ? nodemailer.createTransport({
        host: process.env.SMTP_HOST.trim(),
        port: Number(process.env.SMTP_PORT || 465),
        secure: Number(process.env.SMTP_PORT || 465) === 465,
        auth: {
          user: process.env.SMTP_USER.trim(),
          pass: String(process.env.SMTP_PASS).replace(/\s+/g, ''),
        },
        connectionTimeout: 10000,
        greetingTimeout: 10000,
        socketTimeout: 15000,
      })
    : null;

const sendReportNotificationEmail = async ({
  reportId,
  reporterId,
  reportedUserId,
  reason,
  details,
}) => {
  if (!process.env.BREVO_API_KEY) {
    console.log('[MODERATION] Липсва BREVO_API_KEY — сигналът е записан само в MongoDB:', {
      reportId,
      reporterId,
      reportedUserId,
      reason,
    });
    return;
  }

  const alertRecipient = (process.env.MODERATION_ALERT_EMAIL || 'matchly.bg@gmail.com').trim();
  const senderEmail = (process.env.BREVO_SENDER_EMAIL || 'matchly.bg@gmail.com').trim();

  const [reporter, reportedUser] = await Promise.all([
    User.findById(reporterId).select('firstName name email').lean().catch(() => null),
    User.findById(reportedUserId).select('firstName name email gender age').lean().catch(() => null),
  ]);

  const reporterLabel = reporter
    ? `${reporter.firstName || reporter.name || 'Без име'} (${reporter._id})`
    : String(reporterId);
  const reportedLabel = reportedUser
    ? `${reportedUser.firstName || reportedUser.name || 'Без име'} (${reportedUser._id})`
    : String(reportedUserId);

  const textContent = [
    'Получено е ново докладване в Matchly.',
    `ID на сигнала: ${reportId}`,
    `Причина: ${reason}`,
    `Детайли: ${details || 'Няма'}`,
    `Докладвал: ${reporterLabel}`,
    `Докладван потребител: ${reportedLabel}`,
  ].join('\n');

  const htmlContent = `
    <div style="font-family: Arial, sans-serif; line-height: 1.5;">
      <h3>Ново докладване — Matchly</h3>
      <p><strong>Причина:</strong> ${String(reason)}</p>
      <p><strong>Докладван потребител:</strong> ${reportedLabel}</p>
      <p><strong>Докладвал:</strong> ${reporterLabel}</p>
      <p><strong>Детайли:</strong> ${details ? String(details) : 'Няма'}</p>
      <p><strong>ID на сигнала:</strong> ${String(reportId)}</p>
    </div>
  `;

  const response = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: {
      accept: 'application/json',
      'api-key': process.env.BREVO_API_KEY.trim(),
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      sender: { name: 'Matchly Moderation', email: senderEmail },
      to: [{ email: alertRecipient }],
      subject: `[Matchly] Ново докладване: ${String(reason)}`,
      textContent,
      htmlContent,
    }),
  });

  if (!response.ok) {
    const errText = await response.text();
    throw new Error(`Brevo moderation email (${response.status}): ${errText}`);
  }
};

app.post('/forgot-password', async (req, res) => {
  try {
    const email = String(req.body?.email || '').trim().toLowerCase();
    if (!email) {
      return res.status(400).json({ message: 'Моля, въведете имейл адрес.' });
    }

    const user = await User.findOne({ email });
    if (!user) {
      return res.status(200).json({
        message: 'Ако съществува акаунт с този имейл, изпратихме код за възстановяване.',
      });
    }

    const code = String(Math.floor(100000 + Math.random() * 900000));
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000);

    user.resetPasswordCode = code;
    user.resetPasswordExpires = expiresAt;
    await user.save();

    if (process.env.BREVO_API_KEY) {
      try {
        const response = await fetch('https://api.brevo.com/v3/smtp/email', {
          method: 'POST',
          headers: {
            accept: 'application/json',
            'api-key': process.env.BREVO_API_KEY.trim(),
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            sender: { name: 'Matchly', email: 'matchly.bg@gmail.com' },
            to: [{ email: user.email }],
            subject: 'Код за възстановяване на парола — matchly',
            textContent: `Вашият код за смяна на паролата в matchly е: ${code}\nКодът е валиден 15 минути.`,
            htmlContent: `
              <div style="font-family: Arial, sans-serif; line-height: 1.5;">
                <h2>Възстановяване на парола — matchly</h2>
                <p>Вашият код за потвърждение е:</p>
                <p style="font-size: 24px; font-weight: bold; letter-spacing: 4px;">${code}</p>
                <p>Кодът е валиден 15 минути. Ако не сте заявявали смяна на парола, игнорирайте това съобщение.</p>
              </div>
            `,
          }),
        });

        if (!response.ok) {
          const errText = await response.text();
          throw new Error(`Brevo API (${response.status}): ${errText}`);
        }
      } catch (mailErr) {
        console.error('Грешка при изпращане на имейл:', mailErr.message);
        console.log(`[DEV FALLBACK] Reset code for ${user.email}: ${code}`);
      }
    } else {
      console.log(`[DEV] Reset code for ${user.email}: ${code}`);
    }

    return res.status(200).json({
      message: 'Изпратихме 6-цифрен код за възстановяване на имейла ви.',
    });
  } catch (error) {
    console.error('Грешка в /forgot-password:', error);
    return res.status(500).json({ message: 'Грешка при изпращане на код.' });
  }
});

app.post('/reset-password', async (req, res) => {
  try {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const code = String(req.body?.code || '').trim();
    const newPassword = String(req.body?.newPassword || '');

    if (!email || !code || !newPassword) {
      return res.status(400).json({
        message: 'Моля, въведете имейл, код и нова парола.',
      });
    }

    if (newPassword.length < 6) {
      return res.status(400).json({
        message: 'Новата парола трябва да бъде поне 6 символа.',
      });
    }

    const user = await User.findOne({ email });
    if (
      !user ||
      !user.resetPasswordCode ||
      user.resetPasswordCode !== code ||
      !user.resetPasswordExpires ||
      new Date() > new Date(user.resetPasswordExpires)
    ) {
      return res.status(400).json({
        message: 'Невалиден или изтекъл код.',
      });
    }

    user.password = newPassword;
    user.resetPasswordCode = '';
    user.resetPasswordExpires = null;
    await user.save();

    return res.status(200).json({
      message: 'Паролата е сменена успешно. Вече можете да влезете с новата парола.',
    });
  } catch (error) {
    console.error('Грешка в /reset-password:', error);
    return res.status(500).json({ message: 'Грешка при смяна на паролата.' });
  }
});

app.post('/login', async (req, res) => {
  try {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    const user = await User.findOne({ email });
    if (!user || !user.password) {
      return res.status(401).json({ message: 'Invalid email or password' });
    }
    const isMatch = await bcrypt.compare(password, user.password);
    if (!isMatch) {
      return res.status(401).json({ message: 'Invalid email or password' });
    }
    const token = generateToken(user);
    return res.status(200).json({ token, userId: user._id });
  } catch (error) {
    return res.status(500).json({ message: 'login failed' });
  }
});

function isValidBirthDate(dateInput) {
  if (!dateInput || typeof dateInput !== 'string') return false;

  const trimmed = dateInput.trim();
  let day, month, year;

  const dmyMatch = trimmed.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{4})$/);
  const ymdMatch = trimmed.match(/^(\d{4})[./-](\d{1,2})[./-](\d{1,2})$/);

  if (dmyMatch) {
    day = Number(dmyMatch[1]);
    month = Number(dmyMatch[2]);
    year = Number(dmyMatch[3]);
  } else if (ymdMatch) {
    year = Number(ymdMatch[1]);
    month = Number(ymdMatch[2]);
    day = Number(ymdMatch[3]);
  } else {
    return false;
  }

  const currentYear = new Date().getFullYear();
  if (month < 1 || month > 12) return false;
  if (day < 1 || day > 31) return false;
  if (year < 1900 || year > currentYear) return false;

  const dateObj = new Date(year, month - 1, day);
  const realDate =
    dateObj.getFullYear() === year &&
    dateObj.getMonth() === month - 1 &&
    dateObj.getDate() === day;

  if (!realDate) return false;

  const today = new Date();
  let age = today.getFullYear() - year;
  const monthDiff = today.getMonth() - (month - 1);
  if (monthDiff < 0 || (monthDiff === 0 && today.getDate() < day)) {
    age--;
  }

  return age >= 18;
}

app.post('/register', async (req, res) => {
  try {
    const userData = {
      ...req.body,
      email: String(req.body?.email || '').trim().toLowerCase(),
    };
    console.log('--- Получени данни за регистрация ---:', {
      email: userData.email,
      firstName: userData.firstName,
    });

    if (!userData.email || !userData.password) {
      return res.status(400).json({ message: 'Моля, въведете имейл и парола!' });
    }

    if (!isValidBirthDate(userData.dateOfBirth)) {
      return res.status(400).json({
        message: 'Невалидна дата на раждане (или трябва да си навършил 18 години).',
      });
    }

    const existingUser = await User.findOne({ email: userData.email });
    if (existingUser) {
      return res.status(400).json({ message: 'Потребител с този имейл вече съществува!' });
    }

    const newUser = new User(userData);
    await newUser.save();

    const token = generateToken(newUser);

    return res.status(201).json({
      message: 'Регистрацията е успешна!',
      token,
      userId: newUser._id,
    });
  } catch (error) {
    console.error('Грешка при Mongoose валидация/запис:', error);
    if (error.name === 'ValidationError') {
      const missingFields = Object.keys(error.errors).join(', ');
      return res.status(400).json({
        message: `Липсват задължителни полета: ${missingFields}`,
      });
    }
    return res.status(500).json({ message: 'Грешка на сървъра при регистрация', error: error.message });
  }
});

app.post('/auth/google', async (req, res) => {
  try {
    const { email, name, firstName, photo, googleId } = req.body;

    if (!email) {
      return res.status(400).json({ message: 'Липсва имейл от Google акаунта!' });
    }

    const normalizedEmail = email.trim().toLowerCase();
    let user = await User.findOne({ email: normalizedEmail });
    let isNewUser = false;

    const resolvedFirstName =
      firstName ||
      (name ? name.trim().split(/\s+/)[0] : 'Потребител');

    if (!user) {
      isNewUser = true;
      user = new User({
        email: normalizedEmail,
        password: crypto.randomBytes(24).toString('hex'),
        firstName: resolvedFirstName,
        name: name || resolvedFirstName,
        googleId: googleId || undefined,
        imageUrls: photo ? [photo] : [],
      });
      await user.save();
    } else if (googleId && !user.googleId) {
      user.googleId = googleId;
      if (photo && (!user.imageUrls || user.imageUrls.length === 0)) {
        user.imageUrls = [photo];
      }
      await user.save();
    }

    const token = generateToken(user);
    const hasCompletedProfile = Boolean(user.dateOfBirth && user.gender);

    return res.status(isNewUser ? 201 : 200).json({
      message: isNewUser ? 'Успешна регистрация с Google!' : 'Успешен вход с Google!',
      token,
      userId: user._id,
      isNewUser,
      hasCompletedProfile,
    });
  } catch (error) {
    console.error('Грешка в /auth/google:', error);
    return res.status(500).json({
      message: 'Грешка при вход с Google',
      error: error.message,
    });
  }
});

app.get('/matches', async (req, res) => {
  try {
    const { userId } = req.query;
    const user = await User.findById(userId);
    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }

    const filter = { _id: { $ne: userId }, ...buildGenderPreferenceFilter(user) };

    if (user.ageRange && user.ageRange.min && user.ageRange.max) {
      filter.age = { $gte: user.ageRange.min, $lte: user.ageRange.max };
    }

    const friendIds = (user.matches || []).map((id) => id.toString());
    const crushIds = (user.likedProfiles || []).map((id) => id.toString());
    const blockedIds = (user.blockedUsers || []).map((id) => id.toString());

    const excludeIds = Array.from(new Set([String(userId), ...friendIds, ...crushIds, ...blockedIds]));

    const today = new Date().toDateString();
    const lastDate = user.lastMatchDate;
    let dailyMatchesStr = (user.dailyMatches || []).map((id) => id.toString());

    if (lastDate !== today || dailyMatchesStr.length === 0) {
      const availableMatches = await User.find(filter)
        .where('_id')
        .nin(excludeIds);

      const shuffled = shuffleArray(availableMatches);
      dailyMatchesStr = shuffled.slice(0, 3).map((m) => m._id.toString());

      await User.findByIdAndUpdate(userId, {
        $set: {
          dailyMatches: dailyMatchesStr,
          lastMatchDate: today,
        },
      });
    }

    const activeDailyMatches = dailyMatchesStr.filter((id) => !excludeIds.includes(id));
    const matches = await User.find({ _id: { $in: activeDailyMatches } });

    return res.status(200).json({
      matches,
      totalCount: dailyMatchesStr.length,
      remainingCount: activeDailyMatches.length,
    });
  } catch (error) {
    console.error('Грешка в /matches:', error);
    return res.status(500).json({ message: 'Internal server error' });
  }
});

const EXTRA_LIMIT = 5;
const EXTRA_COOLDOWN_MS = 4 * 60 * 60 * 1000;

app.post('/matches/extra/reset', async (req, res) => {
  try {
    const { userId } = req.body;
    if (!userId) {
      return res.status(400).json({ message: 'Липсва userId' });
    }

    const updatedUser = await User.findByIdAndUpdate(
      userId,
      {
        $set: {
          extraMatchesUnlocked: 0,
          extraMatches: [],
          extraCooldownEndTime: null,
          lastExtraMatchDate: new Date().toDateString(),
        },
      },
      { new: true }
    );

    if (!updatedUser) {
      return res.status(404).json({ message: 'Потребителят не е намерен' });
    }

    return res.status(200).json({
      message: 'Допълнителните предложения са нулирани към 0/5.',
      extraMatchesUnlocked: 0,
      extraCooldownEndTime: null,
    });
  } catch (error) {
    console.error('Грешка в /matches/extra/reset:', error);
    return res.status(500).json({ message: 'Server error', error: error.message });
  }
});

app.get('/matches/extra', async (req, res) => {
  try {
    const { userId } = req.query;
    if (!userId) {
      return res.status(400).json({ message: 'Липсва userId в заявката' });
    }

    let currentUser = await User.findById(userId);
    if (!currentUser) {
      return res.status(404).json({ message: 'Потребителят не е намерен' });
    }

    const now = Date.now();
    const today = new Date().toDateString();
    const cooldownEnd = currentUser.extraCooldownEndTime
      ? Number(currentUser.extraCooldownEndTime)
      : null;

    const hasActiveCooldown = cooldownEnd && !Number.isNaN(cooldownEnd) && now < cooldownEnd;
    const cooldownExpired = cooldownEnd && !Number.isNaN(cooldownEnd) && now >= cooldownEnd;
    const stuckAtLimitWithoutCooldown =
      (currentUser.extraMatchesUnlocked || 0) >= EXTRA_LIMIT && !cooldownEnd;
    const isNewDayForExtra =
      Boolean(currentUser.lastExtraMatchDate) &&
      currentUser.lastExtraMatchDate !== today &&
      !hasActiveCooldown;

    if (cooldownExpired || stuckAtLimitWithoutCooldown || isNewDayForExtra) {
      currentUser = await User.findByIdAndUpdate(
        userId,
        {
          $set: {
            extraMatchesUnlocked: 0,
            extraMatches: [],
            extraCooldownEndTime: null,
            lastExtraMatchDate: today,
          },
        },
        { new: true }
      );
    }

    let extraUnlocked = currentUser.extraMatchesUnlocked || 0;
    let currentExtraIds = (currentUser.extraMatches || []).map((id) => id.toString());

    console.log('EXTRA CHECK ->', {
      userId: String(userId),
      extraUnlocked,
      extraCooldownEndTime: currentUser.extraCooldownEndTime,
      now,
    });

    if (extraUnlocked >= EXTRA_LIMIT) {
      return res.status(200).json({
        matches: [],
        limitReached: true,
        message: `Използвахте всичките ${EXTRA_LIMIT} допълнителни предложения. Ще имате право на още ${EXTRA_LIMIT} след 4 часа!`,
        extraMatchesUnlocked: extraUnlocked,
        extraCooldownEndTime: currentUser.extraCooldownEndTime || null,
      });
    }

    const filter = { _id: { $ne: userId }, ...buildGenderPreferenceFilter(currentUser) };

    const friendIds = (currentUser.matches || []).map((id) => id.toString());
    const crushIds = (currentUser.likedProfiles || []).map((id) => id.toString());
    const blockedIds = (currentUser.blockedUsers || []).map((id) => id.toString());
    const dailyMatchIds = (currentUser.dailyMatches || []).map((id) => id.toString());

    const strictExcludeIds = Array.from(
      new Set([
        userId.toString(),
        ...friendIds,
        ...crushIds,
        ...blockedIds,
        ...dailyMatchIds,
        ...currentExtraIds,
      ])
    );

    const strictCandidates = await User.find(filter)
      .where('_id')
      .nin(strictExcludeIds);

    let extraMatch = null;

    if (strictCandidates.length > 0) {
      extraMatch = strictCandidates[Math.floor(Math.random() * strictCandidates.length)];
    } else {
      const allGenderCandidates = await User.find(filter);
      const hardBlockedSet = new Set([userId.toString(), ...blockedIds]);
      const dailySet = new Set(dailyMatchIds);
      const extraSet = new Set(currentExtraIds);

      let pool = allGenderCandidates.filter((u) => !hardBlockedSet.has(u._id.toString()));

      const nonDailyPool = pool.filter((u) => !dailySet.has(u._id.toString()));
      if (nonDailyPool.length > 0) {
        pool = nonDailyPool;
      }

      const unseenExtraPool = pool.filter((u) => !extraSet.has(u._id.toString()));
      if (unseenExtraPool.length > 0) {
        pool = unseenExtraPool;
      }

      if (pool.length > 0) {
        extraMatch = pool[Math.floor(Math.random() * pool.length)];
      }
    }

    if (!extraMatch) {
      return res.status(200).json({
        matches: [],
        extraMatchesUnlocked: extraUnlocked,
        extraCooldownEndTime: currentUser.extraCooldownEndTime || null,
      });
    }

    const nextCount = extraUnlocked + 1;
    const nextCooldownEndTime = nextCount >= EXTRA_LIMIT ? now + EXTRA_COOLDOWN_MS : null;

    const setFields = {
      extraMatchesUnlocked: nextCount,
      lastExtraMatchDate: today,
      extraCooldownEndTime: nextCooldownEndTime,
    };

    const updatedUser = await User.findByIdAndUpdate(
      userId,
      {
        $set: setFields,
        $addToSet: {
          extraMatches: extraMatch._id,
        },
      },
      { new: true }
    );

    return res.status(200).json({
      matches: [extraMatch],
      extraMatchesUnlocked: updatedUser.extraMatchesUnlocked,
      extraCooldownEndTime: updatedUser.extraCooldownEndTime,
    });
  } catch (error) {
    console.error('Грешка в /matches/extra:', error);
    return res.status(500).json({ message: 'Server error', error: error.message });
  }
});

app.post('/like-profile', async (req, res) => {
  try {
    const { userId, likedUserId, image, comment } = req.body;
    await User.findByIdAndUpdate(likedUserId, {
      $push: { receivedLikes: { userId, image, comment } },
    });
    await User.findByIdAndUpdate(userId, {
      $push: { likedProfiles: likedUserId },
    });
    return res.status(200).json({ message: 'Profile liked successfully' });
  } catch (error) {
    return res.status(500).json({ message: 'Internal server error' });
  }
});

app.get('/search-users', async (req, res) => {
  try {
    const { q, userId } = req.query;
    const queryText = String(q || '').trim();

    if (!queryText) {
      return res.status(200).json({ users: [] });
    }

    const escaped = queryText.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(escaped, 'i');

    const filter = {
      $or: [{ firstName: regex }, { name: regex }],
    };

    if (userId) {
      const currentUser = await User.findById(userId).select('blockedUsers');
      const blockedIds = (currentUser?.blockedUsers || []).map((id) => id.toString());
      filter._id = { $nin: [String(userId), ...blockedIds] };
    }

    const users = await User.find(filter)
      .select('_id firstName name age hometown gender imageUrls')
      .limit(15);

    return res.status(200).json({ users });
  } catch (error) {
    console.error('Грешка в /search-users:', error);
    return res.status(500).json({ message: 'Server error', error: error.message });
  }
});

app.get('/received-likes/:userId', async (req, res) => {
  try {
    const { userId } = req.params;
    const user = await User.findById(userId)
      .populate('receivedLikes.userId', 'firstName gender age imageUrls prompts')
      .select('receivedLikes datingPreferences');

    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }

    const prefs = Array.isArray(user.datingPreferences)
      ? user.datingPreferences.filter(Boolean)
      : [];

    const shouldFilterByGender = prefs.length > 0 && !prefs.includes('Everyone');

    const filteredLikes = (user.receivedLikes || []).filter((item) => {
      if (!shouldFilterByGender) return true;
      const likerGender = item?.userId?.gender;
      if (!likerGender) return true;
      return prefs.includes(likerGender);
    });

    return res.status(200).json({ receivedLikes: filteredLikes });
  } catch (error) {
    return res.status(500).json({ message: 'Internal server error' });
  }
});

app.post('/create-match', async (req, res) => {
  try {
    const { currentUserId, selectedUserId } = req.body;
    await User.findByIdAndUpdate(selectedUserId, {
      $push: { matches: currentUserId },
      $pull: { likedProfiles: currentUserId },
    });
    await User.findByIdAndUpdate(currentUserId, {
      $push: { matches: selectedUserId },
    });
    await User.findByIdAndUpdate(currentUserId, {
      $pull: { receivedLikes: { userId: selectedUserId } },
    });
    return res.status(200).json({ message: 'Match created successfully' });
  } catch (error) {
    return res.status(500).json({ message: 'Error creating a match', error });
  }
});

app.get('/get-matches/:userId', async (req, res) => {
  try {
    const { userId } = req.params;
    const user = await User.findById(userId).populate('matches').select('matches chatLastReadAt');
    if (!user) return res.status(404).json({ message: 'User not found' });

    const matchesWithDetails = await Promise.all(
      (user.matches || []).map(async (match) => {
        const matchIdStr = String(match._id);
        const conversationMsgs = await MessageModel.find({
          $or: [
            { senderId: buildIdFilter(userId), receiverId: buildIdFilter(match._id) },
            { senderId: buildIdFilter(match._id), receiverId: buildIdFilter(userId) },
          ],
        })
          .sort({ timestamp: 1, createdAt: 1 })
          .select('senderId receiverId message status timestamp createdAt');

        const messagesCount = conversationMsgs.length;
        const lastMsg = messagesCount > 0 ? conversationMsgs[messagesCount - 1] : null;

        let turnsCount = 0;
        let lastSender = null;
        for (const msg of conversationMsgs) {
          const sId = msg?.senderId ? String(msg.senderId) : null;
          if (!sId) continue;
          if (lastSender === null) {
            lastSender = sId;
            turnsCount = 1;
          } else if (sId !== lastSender) {
            lastSender = sId;
            turnsCount += 1;
          }
        }

        const lastTime = lastMsg ? lastMsg.timestamp || lastMsg.createdAt : null;
        const lastSenderIdStr = lastMsg?.senderId ? String(lastMsg.senderId) : null;
        const lastMsgTime = lastTime ? new Date(lastTime).getTime() : 0;
        const lastReadTime = getLastReadTimestamp(user, matchIdStr);

        const hasUnread = Boolean(
          lastMsg &&
          lastSenderIdStr === matchIdStr &&
          lastMsgTime > lastReadTime
        );
        const unreadCount = hasUnread ? 1 : 0;

        return {
          ...match._doc,
          lastMessage: lastMsg ? lastMsg.message : null,
          lastSenderId: lastSenderIdStr,
          lastMessageStatus: lastMsg?.status || 'sent',
          lastMessageAt: lastTime,
          messagesCount,
          turnsCount,
          unreadCount,
        };
      })
    );

    return res.status(200).json({ matches: matchesWithDetails });
  } catch (error) {
    console.error('Грешка в /get-matches:', error);
    return res.status(500).json({ message: 'Internal server error', error: error.message });
  }
});

app.post('/chat/create', async (req, res) => {
  try {
    const senderId = req.body.senderId || req.body.sender;
    const receiverId = req.body.receiverId || req.body.receiver;
    const messageText = req.body.message;

    if (!senderId || !receiverId) {
      return res.status(400).json({ error: 'Липсват senderId или receiverId в заявката!' });
    }

    await User.findByIdAndUpdate(senderId, {
      $addToSet: { matches: receiverId },
    });
    await User.findByIdAndUpdate(receiverId, {
      $addToSet: { matches: senderId },
    });

    if (messageText) {
      const newMessage = new MessageModel({
        senderId,
        receiverId,
        message: messageText,
        status: 'sent',
      });
      await newMessage.save();
      await sendPushNotification({ senderId, receiverId, messageId: newMessage._id });
    }

    return res.status(200).json({
      members: [senderId, receiverId],
      message: 'Чатът е готов и е добавен в matches',
    });
  } catch (error) {
    console.error('Грешка в /chat/create:', error);
    return res.status(500).json({ error: error.message });
  }
});

app.post('/messages', async (req, res) => {
  try {
    const { senderId, receiverId, message, chatId, messageType } = req.body;
    const finalMessageText = message || req.body.messageText;
    const resolvedType = req.body.type === 'gif' || messageType === 'gif' ? 'gif' : 'text';
    const resolvedGifUrl = resolvedType === 'gif' ? String(req.body.gifUrl || '') : '';

    await User.findByIdAndUpdate(senderId, {
      $addToSet: { matches: receiverId },
    });
    await User.findByIdAndUpdate(receiverId, {
      $addToSet: { matches: senderId },
    });

    const newMessage = new MessageModel({
      senderId,
      receiverId,
      message: resolvedType === 'gif' ? (finalMessageText || '[GIF]') : finalMessageText,
      type: resolvedType,
      gifUrl: resolvedGifUrl,
      chatId,
      messageType: messageType || resolvedType,
      status: 'sent',
    });

    await newMessage.save();
    await sendPushNotification({
      senderId,
      receiverId,
      messageId: newMessage._id,
    });

    io.to(receiverId.toString()).emit('receiveMessage', newMessage);

    return res.status(201).json(newMessage);
  } catch (error) {
    console.log('Error sending message', error);
    return res.status(500).json({ message: 'Error sending message', error: error.message });
  }
});

app.get('/messages', async (req, res) => {
  try {
    const { senderId, receiverId } = req.query;
    const messages = await MessageModel.find({
      $or: [
        { senderId, receiverId },
        { senderId: receiverId, receiverId: senderId },
      ],
    }).populate('senderId', '_id name');
    return res.status(200).json(messages);
  } catch (error) {
    return res.status(500).json({ message: 'Error in getting messages', error });
  }
});

app.put('/messages/read', async (req, res) => {
  try {
    const { senderId, receiverId } = req.body;
    if (!senderId || !receiverId) {
      return res.status(400).json({ message: 'Липсват senderId или receiverId' });
    }

    const nowDate = new Date();
    await User.findByIdAndUpdate(senderId, {
      $set: { [`chatLastReadAt.${String(receiverId)}`]: nowDate },
    });

    const result = await MessageModel.updateMany(
      {
        senderId: buildIdFilter(receiverId),
        receiverId: buildIdFilter(senderId),
        status: { $ne: 'read' },
      },
      { $set: { status: 'read' } }
    );

    io.to(String(receiverId)).emit('messagesRead', { readerId: String(senderId) });

    return res.status(200).json({
      success: true,
      modifiedCount: result?.modifiedCount ?? result?.nModified ?? 0,
      lastReadAt: nowDate,
    });
  } catch (error) {
    console.error('Грешка при маркиране като прочетено:', error);
    return res.status(500).json({ message: 'Грешка на сървъра' });
  }
});

app.post('/messages/react', async (req, res) => {
  try {
    const { messageId, userId, emoji } = req.body;
    if (!messageId || !userId || !emoji) {
      return res.status(400).json({ message: 'Липсват messageId, userId или emoji' });
    }

    const msgDoc = await MessageModel.findById(messageId);
    if (!msgDoc) {
      return res.status(404).json({ message: 'Съобщението не е намерено' });
    }

    const currentReactions = Array.isArray(msgDoc.reactions) ? [...msgDoc.reactions] : [];
    const userStr = String(userId);
    const existingIdx = currentReactions.findIndex((r) => String(r.userId) === userStr);

    if (existingIdx >= 0) {
      if (currentReactions[existingIdx].emoji === emoji) {
        currentReactions.splice(existingIdx, 1);
      } else {
        currentReactions[existingIdx] = { userId: userStr, emoji: String(emoji) };
      }
    } else {
      currentReactions.push({ userId: userStr, emoji: String(emoji) });
    }

    msgDoc.reactions = currentReactions;
    await msgDoc.save();

    if (msgDoc.receiverId) {
      io.to(String(msgDoc.receiverId)).emit('messageReactionUpdated', {
        messageId: String(msgDoc._id),
        reactions: currentReactions,
      });
    }
    if (msgDoc.senderId) {
      io.to(String(msgDoc.senderId)).emit('messageReactionUpdated', {
        messageId: String(msgDoc._id),
        reactions: currentReactions,
      });
    }

    return res.status(200).json({
      messageId: String(msgDoc._id),
      reactions: currentReactions,
    });
  } catch (error) {
    console.error('Грешка в /messages/react:', error);
    return res.status(500).json({ message: 'Грешка на сървъра', error: error.message });
  }
});

io.on('connection', (socket) => {
  console.log('a user is connected');

  socket.on('join', (userId) => {
    if (userId) {
      socket.join(userId.toString());
    }
  });

  socket.on('sendMessage', async (data) => {
    try {
      const { senderId, receiverId, message, type, gifUrl } = data;
      const resolvedType = type === 'gif' ? 'gif' : 'text';
      const resolvedGifUrl = resolvedType === 'gif' ? String(gifUrl || '') : '';

      await User.findByIdAndUpdate(senderId, {
        $addToSet: { matches: receiverId },
      });
      await User.findByIdAndUpdate(receiverId, {
        $addToSet: { matches: senderId },
      });

      const newMessage = new MessageModel({
        senderId,
        receiverId,
        message: resolvedType === 'gif' ? (message || '[GIF]') : message,
        type: resolvedType,
        gifUrl: resolvedGifUrl,
        status: 'sent',
      });
      await newMessage.save();

      await sendPushNotification({
        senderId,
        receiverId,
        messageId: newMessage._id,
      });

      io.to(receiverId.toString()).emit('receiveMessage', newMessage);
      socket.emit('messageSentAck', {
        tempId: data.tempId,
        messageId: newMessage._id,
        status: 'sent',
      });
    } catch (error) {
      console.log('Error handling socket messages:', error);
    }
  });

  socket.on('messageReaction', ({ messageId, receiverId, reactions }) => {
    if (!messageId || !receiverId) return;
    io.to(String(receiverId)).emit('messageReactionUpdated', {
      messageId: String(messageId),
      reactions: Array.isArray(reactions) ? reactions : [],
    });
  });

  socket.on('markAsRead', async ({ senderId, receiverId }) => {
    try {
      if (!senderId || !receiverId) return;
      await User.findByIdAndUpdate(senderId, {
        $set: { [`chatLastReadAt.${String(receiverId)}`]: new Date() },
      });
      await MessageModel.updateMany(
        {
          senderId: buildIdFilter(receiverId),
          receiverId: buildIdFilter(senderId),
          status: { $ne: 'read' },
        },
        { $set: { status: 'read' } }
      );
      io.to(String(receiverId)).emit('messagesRead', { readerId: String(senderId) });
    } catch (error) {
      console.error('Socket markAsRead error:', error);
    }
  });

  socket.on('disconnect', () => {
    console.log('user disconnected');
  });
});

app.post('/chat/delete', async (req, res) => {
  try {
    const { currentUserId, targetUserId } = req.body;

    if (!currentUserId || !targetUserId) {
      return res.status(400).json({ message: 'Липсват идентификатори!' });
    }

    await User.findByIdAndUpdate(currentUserId, {
      $pull: {
        matches: targetUserId,
        likedProfiles: targetUserId,
        dailyMatches: targetUserId,
        extraMatches: targetUserId,
      },
    });

    await User.findByIdAndUpdate(targetUserId, {
      $pull: {
        matches: currentUserId,
        likedProfiles: currentUserId,
        dailyMatches: currentUserId,
        extraMatches: currentUserId,
      },
    });

    await MessageModel.deleteMany({
      $or: [
        { senderId: currentUserId, receiverId: targetUserId },
        { senderId: targetUserId, receiverId: currentUserId },
      ],
    });

    return res.status(200).json({ message: 'Чатът е изтрит и потребителят е върнат в предложенията.' });
  } catch (error) {
    console.error('Грешка при изтриване на чат:', error);
    return res.status(500).json({ message: 'Грешка на сървъра', error: error.message });
  }
});

app.post('/user/block', async (req, res) => {
  try {
    const { currentUserId, targetUserId } = req.body;

    if (!currentUserId || !targetUserId) {
      return res.status(400).json({ message: 'Липсват идентификатори!' });
    }

    await User.findByIdAndUpdate(currentUserId, {
      $pull: {
        matches: targetUserId,
        likedProfiles: targetUserId,
        dailyMatches: targetUserId,
        extraMatches: targetUserId,
      },
      $addToSet: { blockedUsers: targetUserId },
    });

    await User.findByIdAndUpdate(targetUserId, {
      $pull: {
        matches: currentUserId,
        likedProfiles: currentUserId,
        dailyMatches: currentUserId,
        extraMatches: currentUserId,
      },
    });

    return res.status(200).json({ message: 'Потребителят е блокиран успешно.' });
  } catch (error) {
    console.error('Грешка при блокиране:', error);
    return res.status(500).json({ message: 'Грешка на сървъра', error: error.message });
  }
});

const ReportSchema = new mongoose.Schema(
  {
    reporterId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    reportedUserId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    reason: { type: String, required: true, trim: true },
    details: { type: String, default: '', trim: true },
  },
  { timestamps: true }
);
const ReportModel = mongoose.models.Report || mongoose.model('Report', ReportSchema);
//Репорти и докладвания

const FeedbackSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: false },
    message: { type: String, required: true, trim: true },
    source: { type: String, default: 'app', trim: true },
  },
  { timestamps: true }
);
const FeedbackModel = mongoose.models.Feedback || mongoose.model('Feedback', FeedbackSchema);

app.post('/feedback', async (req, res) => {
  try {
    const { userId, message, source } = req.body;
    const cleanMessage = String(message || '').trim();

    if (!cleanMessage) {
      return res.status(400).json({ message: 'Моля, въведете текст на отзива или сигнала.' });
    }

    const created = await FeedbackModel.create({
      userId: userId && mongoose.Types.ObjectId.isValid(String(userId)) ? userId : undefined,
      message: cleanMessage.slice(0, 1000),
      source: String(source || 'ProfileScreen').slice(0, 60),
    });

    if (process.env.BREVO_API_KEY) {
      const alertRecipient = (process.env.MODERATION_ALERT_EMAIL || 'matchly.bg@gmail.com').trim();
      const senderEmail = (process.env.BREVO_SENDER_EMAIL || 'matchly.bg@gmail.com').trim();

      fetch('https://api.brevo.com/v3/smtp/email', {
        method: 'POST',
        headers: {
          accept: 'application/json',
          'api-key': process.env.BREVO_API_KEY.trim(),
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          sender: { name: 'Matchly Feedback', email: senderEmail },
          to: [{ email: alertRecipient }],
          subject: '[Matchly] Нов отзив / сигнал в приложението',
          textContent: `ID: ${created._id}\nОт потребител: ${userId || 'Неизвестен'}\nИзточник: ${created.source}\n\nСъобщение:\n${created.message}`,
        }),
      }).catch((err) => console.error('Грешка при имейл за feedback:', err.message));
    }

    return res.status(201).json({
      message: 'Благодарим! Вашият отзив беше изпратен успешно.',
    });
  } catch (error) {
    console.error('Грешка в /feedback:', error);
    return res.status(500).json({ message: 'Грешка на сървъра', error: error.message });
  }
});
app.post('/user/report', async (req, res) => {
  try {
    const { reporterId, reportedUserId, reason, details } = req.body;

    if (!reporterId || !reportedUserId || !reason) {
      return res.status(400).json({ message: 'Липсват задължителни данни за докладване.' });
    }

    if (String(reporterId) === String(reportedUserId)) {
      return res.status(400).json({ message: 'Не можете да докладвате собствения си профил.' });
    }

    const createdReport = await ReportModel.create({
      reporterId,
      reportedUserId,
      reason: String(reason).slice(0, 120),
      details: details ? String(details).slice(0, 500) : '',
    });

    sendReportNotificationEmail({
      reportId: createdReport._id,
      reporterId,
      reportedUserId,
      reason: createdReport.reason,
      details: createdReport.details,
    }).catch((mailErr) => {
      console.error('Грешка при пращане на имейл за докладване:', mailErr.message);
    });

    return res.status(201).json({
      message: 'Сигналът е изпратен успешно. Екипът ни ще го прегледа.',
    });
  } catch (error) {
    console.error('Грешка при докладване:', error);
    return res.status(500).json({ message: 'Грешка на сървъра', error: error.message });
  }
});

app.get('/zitora-profiles', async (req, res) => {
  try {
    const { userId } = req.query;
    const currentUser = await User.findById(userId);
    if (!currentUser) {
      return res.status(404).json({ message: 'User not found' });
    }

    const filter = { _id: { $ne: userId }, ...buildGenderPreferenceFilter(currentUser) };

    const friendIds = (currentUser.matches || []).map((id) => id.toString());
    const crushIds = (currentUser.likedProfiles || []).map((id) => id.toString());
    const blockedIds = (currentUser.blockedUsers || []).map((id) => id.toString());

    const excludeIds = Array.from(new Set([String(userId), ...friendIds, ...crushIds, ...blockedIds]));

    const profiles = await User.find(filter).where('_id').nin(excludeIds);

    return res.status(200).json({ profiles });
  } catch (error) {
    console.error('Грешка в /zitora-profiles:', error);
    return res.status(500).json({ message: 'Internal server error', error: error.message });
  }
});

app.post('/zitora-toss', async (req, res) => {
  try {
    const { userId } = req.body;
    const currentUser = await User.findById(userId);
    if (!currentUser) {
      return res.status(404).json({ message: 'Потребителят не е намерен' });
    }

    const today = new Date().toDateString();
    let tossCount = currentUser.zitoraTossCount || 0;
    const lastTossDate = currentUser.lastZitoraTossDate;

    if (lastTossDate !== today) {
      tossCount = 0;
      await User.findByIdAndUpdate(userId, {
        $set: { zitoraTossCount: 0, lastZitoraTossDate: today },
      });
    }

    if (tossCount >= 5) {
      return res.status(400).json({ message: 'Достигнат е максималният дневен лимит от 5 хвърляния!' });
    }

    const updatedUser = await User.findByIdAndUpdate(
      userId,
      {
        $set: { lastZitoraTossDate: today },
        $inc: { zitoraTossCount: 1 },
      },
      { new: true }
    );

    return res.status(200).json({ zitoraTossCount: updatedUser.zitoraTossCount });
  } catch (error) {
    console.error('Грешка в /zitora-toss:', error);
    return res.status(500).json({ message: 'Server error', error: error.message });
  }
});

app.post('/change-password', async (req, res) => {
  try {
    const { userId, currentPassword, newPassword } = req.body;

    if (!userId || !currentPassword || !newPassword) {
      return res.status(400).json({ message: 'Моля, попълнете всички полета.' });
    }

    if (String(newPassword).length < 6) {
      return res.status(400).json({ message: 'Новата парола трябва да е поне 6 символа.' });
    }

    const user = await User.findById(userId);
    if (!user || !user.password) {
      return res.status(404).json({ message: 'Потребителят не е намерен.' });
    }

    const isMatch = await bcrypt.compare(String(currentPassword), user.password);
    if (!isMatch) {
      return res.status(401).json({ message: 'Текущата парола е грешна.' });
    }

    user.password = String(newPassword);
    await user.save();

    return res.status(200).json({ message: 'Паролата е променена успешно.' });
  } catch (error) {
    console.error('Грешка в /change-password:', error);
    return res.status(500).json({ message: 'Грешка на сървъра при смяна на паролата.' });
  }
});
// za deca
app.get('/child-safety', (req, res) => {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  return res.status(200).send(`<!DOCTYPE html>
<html lang="bg">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Matchly — Стандарти за безопасност на децата / Child Safety Standards (CSAE / CSAM)</title>
  <style>
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: #1a1625;
      color: #f3effa;
      line-height: 1.65;
      margin: 0;
      padding: 24px;
    }
    .container {
      max-width: 780px;
      margin: 0 auto;
      background: #251e35;
      border: 1px solid #3e2f5c;
      border-radius: 16px;
      padding: 28px;
    }
    h1, h2 {
      color: #ffffff;
      margin-top: 0;
    }
    h2 {
      font-size: 19px;
      margin-top: 24px;
      color: #d4a5ff;
    }
    p, li {
      color: #dfd8ee;
      font-size: 15px;
    }
    .badge {
      display: inline-block;
      background: #9b51e0;
      color: #fff;
      font-size: 12px;
      font-weight: 700;
      padding: 4px 10px;
      border-radius: 999px;
      margin-bottom: 12px;
    }
    .box {
      background: #1a1625;
      border: 1px solid #3c3254;
      border-radius: 12px;
      padding: 16px;
      margin-top: 12px;
    }
    .divider {
      border: 0;
      border-top: 1px solid #3e2f5c;
      margin: 36px 0;
    }
    a {
      color: #d4a5ff;
    }
  </style>
</head>
<body>
  <div class="container">
    <!-- BULGARIAN VERSION -->
    <span class="badge">MATCHLY • БЕЗОПАСНОСТ НА ДЕЦАТА</span>
    <h1>Стандарти срещу сексуално насилие и експлоатация на деца (CSAE / CSAM)</h1>
    <p>
      Приложението <strong>Matchly</strong> има политика на нулева толерантност към сексуалното насилие
      и сексуалната експлоатация на деца (<strong>CSAE</strong>), както и към материалите със сексуално
      насилие над деца (<strong>CSAM</strong>). Matchly е предназначено само за пълнолетни потребители (18+).
    </p>

    <h2>1. Забранено поведение и съдържание</h2>
    <ul>
      <li>Категорично се забраняват всякакво сексуално насилие, експлоатация, груминг, принуда или тормоз спрямо лица под 18 години.</li>
      <li>Категорично се забранява качването, споделянето, търсенето или разпространението на материали със сексуално насилие над деца (CSAM).</li>
      <li>Не се допускат профили на непълнолетни лица или опити за въвеждане в заблуждение относно възрастта.</li>
    </ul>

    <h2>2. Подаване на сигнали в приложението</h2>
    <p>
      Потребителите могат да подават сигнали директно в <strong>Matchly</strong> без да напускат приложението:
    </p>
    <ul>
      <li>Чрез бутона за опции в детайлите на потребителски профил (<strong>Докладвай профила</strong> -> <em>Непълнолетен / Безопасност на децата</em> или друга причина, както и <strong>Блокирай</strong>).</li>
      <li>Чрез раздела <strong>Настройки на акаунта</strong> -> <strong>Отзив / сигнал в приложението</strong>.</li>
    </ul>

    <h2>3. Мерки при сигнал или нарушение</h2>
    <ul>
      <li>При получен сигнал или открито нарушение профилите и съдържанието се проверяват приоритетно.</li>
      <li>При потвърждение на CSAE / CSAM се предприемат незабавни мерки, включително премахване на съдържанието, блокиране/изтриване на акаунта и съдействие на компетентните органи съгласно приложимото законодателство.</li>
    </ul>

    <h2>4. Лице за връзка относно безопасността на децата</h2>
    <div class="box">
      <p style="margin: 0;">
        <strong>Приложение:</strong> Matchly<br />
        <strong>Имейл за контакт по безопасност на децата:</strong>
        <a href="mailto:matchly.bg@gmail.com">matchly.bg@gmail.com</a>
      </p>
    </div>

    <hr class="divider" />

    <!-- ENGLISH VERSION -->
    <span class="badge">MATCHLY • CHILD SAFETY STANDARDS</span>
    <h1>Standards Against Child Sexual Abuse and Exploitation (CSAE / CSAM)</h1>
    <p>
      The <strong>Matchly</strong> app maintains a zero-tolerance policy toward Child Sexual Abuse and
      Exploitation (<strong>CSAE</strong>) and Child Sexual Abuse Material (<strong>CSAM</strong>).
      Matchly is intended strictly for adults (18+).
    </p>

    <h2>1. Prohibited Conduct and Content</h2>
    <ul>
      <li>Any form of sexual abuse, exploitation, grooming, coercion, or harassment involving minors under 18 is strictly prohibited.</li>
      <li>Uploading, sharing, requesting, or distributing Child Sexual Abuse Material (CSAM) is strictly prohibited.</li>
      <li>Accounts created by minors or attempts to misrepresent age are not allowed.</li>
    </ul>

    <h2>2. In-App Reporting Mechanism</h2>
    <p>
      Users can report concerns directly inside <strong>Matchly</strong> without leaving the app:
    </p>
    <ul>
      <li>Through the options menu on any user's profile (<strong>Report Profile</strong> -> <em>Underage / Child Safety</em> or another reason, as well as <strong>Block</strong>).</li>
      <li>Through <strong>Account Settings</strong> -> <strong>In-app feedback / report</strong>.</li>
    </ul>

    <h2>3. Enforcement and Response</h2>
    <ul>
      <li>All reports and detected violations related to child safety are reviewed with highest priority.</li>
      <li>Upon confirming CSAE or CSAM, we take immediate action, including removing the content, suspending/deleting the offending account, and cooperating with relevant authorities in accordance with applicable child safety laws.</li>
    </ul>

    <h2>4. Child Safety Point of Contact</h2>
    <div class="box">
      <p style="margin: 0;">
        <strong>App:</strong> Matchly<br />
        <strong>Child Safety Contact Email:</strong>
        <a href="mailto:matchly.bg@gmail.com">matchly.bg@gmail.com</a>
      </p>
    </div>
  </div>
</body>
</html>`);
});
app.delete('/delete-account/:userId', async (req, res) => {
  try {
    const { userId } = req.params;

    const user = await User.findById(userId);
    if (!user) {
      return res.status(404).json({ message: 'Потребителят не е намерен.' });
    }

    await User.updateMany(
      {},
      {
        $pull: {
          matches: userId,
          likedProfiles: userId,
          dailyMatches: userId,
          extraMatches: userId,
          blockedUsers: userId,
          receivedLikes: { userId },
        },
      }
    );

    await MessageModel.deleteMany({
      $or: [{ senderId: userId }, { receiverId: userId }],
    });

    await User.findByIdAndDelete(userId);

    return res.status(200).json({ message: 'Акаунтът и всички данни са изтрити успешно.' });
  } catch (error) {
    console.error('Грешка в /delete-account:', error);
    return res.status(500).json({ message: 'Грешка при изтриване на акаунта.' });
  }
});

app.put('/update-profile/:userId', async (req, res) => {
  try {
    const { userId } = req.params;
    const {
      hometown,
      location,
      dateOfBirth,
      imageUrls,
      firstName,
      height,
      occupation,
      interests,
      lookingFor,
      datingPreferences,
      mood,
      prompts,
    } = req.body;

    const updateData = {};
    if (hometown !== undefined) updateData.hometown = hometown;
    if (location !== undefined) updateData.location = location;
    if (dateOfBirth !== undefined) updateData.dateOfBirth = dateOfBirth;
    if (imageUrls !== undefined) updateData.imageUrls = imageUrls;
    if (firstName !== undefined) updateData.firstName = firstName;
    if (height !== undefined) {
      if (height === null || height === '') {
        updateData.height = null;
      } else {
        const numHeight = Number(height);
        if (!Number.isFinite(numHeight) || numHeight < 120 || numHeight > 220) {
          return res.status(400).json({
            message: 'Височината трябва да бъде число между 120 и 220 см.',
          });
        }
        updateData.height = Math.round(numHeight);
      }
    }
    if (occupation !== undefined) updateData.occupation = occupation;
    if (interests !== undefined) updateData.interests = interests;
    if (lookingFor !== undefined) updateData.lookingFor = lookingFor;
    if (datingPreferences !== undefined) {
      updateData.datingPreferences = datingPreferences;
      updateData.dailyMatches = [];
      updateData.lastMatchDate = '';
      updateData.extraMatches = [];
      updateData.extraMatchesUnlocked = 0;
      updateData.extraCooldownEndTime = null;
    }
    if (mood !== undefined) updateData.mood = mood;
    if (prompts !== undefined) updateData.prompts = prompts;

    const updatedUser = await User.findByIdAndUpdate(
      userId,
      { $set: updateData },
      { new: true }
    );

    if (!updatedUser) {
      return res.status(404).json({ message: 'Потребителят не е намерен' });
    }

    return res.status(200).json({
      message: 'Профилът е обновен успешно',
      user: updatedUser,
    });
  } catch (error) {
    console.error('Грешка при обновяване на профила:', error);
    return res.status(500).json({ message: 'Грешка на сървъра', error: error.message });
  }
});

app.get('/', (req, res) => {
  res.status(200).json({ status: 'ok', service: 'matchly-api' });
});
app.get('/delete-account-info', (req, res) => {
  res.status(200).type('html').send(`<!DOCTYPE html>
<html lang="bg">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Изтриване на акаунт и данни — Matchly</title>
  <style>
    body {
      font-family: Arial, sans-serif;
      max-width: 720px;
      margin: 40px auto;
      padding: 0 20px;
      line-height: 1.6;
      color: #222;
    }
    h1, h2 { color: #1a1625; }
    .box {
      background: #f6f4fa;
      border-left: 4px solid #9b51e0;
      padding: 14px 18px;
      margin: 18px 0;
      border-radius: 6px;
    }
  </style>
</head>
<body>
  <h1>Изтриване на акаунт и данни — Matchly</h1>
  <p>Потребителите на <strong>Matchly</strong> могат да изтрият своя акаунт и свързаните с него данни по два начина:</p>

  <div class="box">
    <h2>1. Директно в приложението</h2>
    <p>Влезте в своя профил в приложението Matchly, отворете настройките на акаунта и изберете опцията за изтриване на акаунт. Изтриването премахва акаунта и свързаните с него данни от активната система.</p>
  </div>

  <div class="box">
    <h2>2. Чрез заявка по имейл</h2>
    <p>Ако нямате достъп до приложението или предпочитате да подадете заявка ръчно, изпратете имейл до <a href="mailto:matchly.bg@gmail.com">matchly.bg@gmail.com</a> от имейл адреса, с който сте регистрирани, със тема <em>„Заявка за изтриване на акаунт — Matchly“</em>. Заявките се обработват в срок до 7 дни.</p>
  </div>

  <h2>Какви данни се изтриват</h2>
  <ul>
    <li>Профилна информация (име, възраст/дата на раждане, пол, населено място, предпочитания и снимки).</li>
    <li>Списъци с харесвания, мачове, дневни и допълнителни предложения и блокирания.</li>
    <li>Чат съобщения, разменени с други потребители.</li>
  </ul>
  <p>След приключване на изтриването профилът не може да бъде възстановен. Минимални технически записи за сигурност или предотвратяване на злоупотреби могат да бъдат запазени само ако това се изисква по закон или за защита на платформата.</p>
</body>
</html>`);
});
server.listen(port, '0.0.0.0', () => {
  console.log(`Server is running on port ${port} for all network devices`);
});
