import { AppRegistry } from 'react-native';
import messaging from '@react-native-firebase/messaging';
import notifee, { AndroidImportance, EventType } from '@notifee/react-native';
import App from './App';
import { name as appName } from './app.json';

const seenMessageIds = new Set();

function markMessageSeen(messageId) {
  if (!messageId) return false;
  if (seenMessageIds.has(messageId)) return true;
  seenMessageIds.add(messageId);
  if (seenMessageIds.size > 200) {
    const firstKey = seenMessageIds.values().next().value;
    seenMessageIds.delete(firstKey);
  }
  return false;
}

async function displayIncomingNotification(remoteMessage) {
  const msgId =
    remoteMessage?.messageId ||
    remoteMessage?.data?.messageId ||
    null;

  if (markMessageSeen(msgId)) {
    return;
  }

  const title =
    remoteMessage?.data?.title ||
    remoteMessage?.notification?.title ||
    'Ново съобщение';
  const body =
    remoteMessage?.data?.body ||
    remoteMessage?.notification?.body ||
    '';
  const channelId =
    remoteMessage?.data?.channelId || 'chat_messages';

  if (!body && !title) return;

  await notifee.createChannel({
    id: channelId,
    name: 'Съобщения в чата',
    importance: AndroidImportance.HIGH,
  });

  await notifee.displayNotification({
    ...(msgId ? { id: String(msgId) } : {}),
    title: String(title),
    body: String(body),
    data: remoteMessage?.data || {},
    android: {
      channelId,
      importance: AndroidImportance.HIGH,
      pressAction: {
        id: 'default',
      },
    },
  });
}

notifee.onBackgroundEvent(async ({ type, detail }) => {
  if (type === EventType.PRESS) {
    // Навигация или обработка при натискане на фоново известие
  }
});

messaging().setBackgroundMessageHandler(async remoteMessage => {
  console.log('Message handled in the background!', remoteMessage);
  await displayIncomingNotification(remoteMessage);
});

AppRegistry.registerComponent(appName, () => App);
