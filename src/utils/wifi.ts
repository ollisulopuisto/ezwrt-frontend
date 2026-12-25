import qrcode from 'qrcode-generator';

// The library cuts characters down to one byte; phones read UTF-8.
qrcode.stringToBytes = (text) => [...new TextEncoder().encode(text)];

/** Special characters would otherwise end the field early. */
const escape = (text: string) => text.replace(/([\\;,:"])/g, '\\$1');

/** What a phone reads to join a network. */
export const wifiQrPayload = (ssid: string, key?: string): string =>
  `WIFI:S:${escape(ssid)};${key ? `T:WPA;P:${escape(key)}` : 'T:nopass'};;`;

export const wifiQrDataUrl = (ssid: string, key?: string): string => {
  const qr = qrcode(0, 'L');
  qr.addData(wifiQrPayload(ssid, key));
  qr.make();
  return qr.createDataURL(4);
};
