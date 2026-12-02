/** GET /api/devices (app/api/devices/route.ts); safe for the client */

export interface DeviceView {
  id: string;
  /** From its user agent at sign-in: "Chrome on Windows" */
  label: string;
  /** Signed in, epoch ms */
  createdAt: number;
  /** Last request, epoch ms (written at most once a minute) */
  lastSeenAt: number;
  /** The device asking */
  current: boolean;
}

export interface DevicesResponse {
  /** Sign-in is set up on this server; without it there are no devices */
  enabled: boolean;
  devices: DeviceView[];
}
