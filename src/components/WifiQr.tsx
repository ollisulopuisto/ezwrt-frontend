import { useMemo, type FC } from 'react';
import { wifiQrDataUrl } from '../utils/wifi';

/** In a file of its own, so that the QR library only loads when it is needed. */
const WifiQr: FC<{ ssid: string; wifiKey?: string }> = ({ ssid, wifiKey }) => {
  const src = useMemo(() => wifiQrDataUrl(ssid, wifiKey), [ssid, wifiKey]);
  return (
    <figure className="qr-container">
      <img src={src} alt={`QR code to join ${ssid}`} width="160" />
      <figcaption>Scan with a phone's camera to join</figcaption>
    </figure>
  );
};

export default WifiQr;
