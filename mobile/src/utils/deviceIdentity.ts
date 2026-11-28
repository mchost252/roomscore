import { Platform } from 'react-native';
import * as Device from 'expo-device';

import { storage } from '../../services/storage';

const DEVICE_ID_KEY = 'krios_device_id';
let cachedDeviceId: string | null = null;

const randomId = () => {
  const stamp = Date.now().toString(36);
  const a = Math.random().toString(36).slice(2, 10);
  const b = Math.random().toString(36).slice(2, 10);
  return `${stamp}-${a}-${b}`;
};

export const getDeviceId = async (): Promise<string> => {
  if (cachedDeviceId) return cachedDeviceId;
  const stored = await storage.getItem(DEVICE_ID_KEY);
  if (stored) {
    cachedDeviceId = stored;
    return stored;
  }
  const id = randomId();
  cachedDeviceId = id;
  await storage.setItem(DEVICE_ID_KEY, id);
  return id;
};

export const getDeviceName = (): string => {
  const model = Device.modelName || Device.deviceName;
  if (model) return model;
  return Platform.OS === 'ios' ? 'iPhone' : 'Android device';
};
