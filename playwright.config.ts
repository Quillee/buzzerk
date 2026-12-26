import { defineConfig, devices } from '@playwright/test';

const LOCAL_PEER_ENV = {
  VITE_PEER_HOST: 'localhost',
  VITE_PEER_PORT: '9000',
  VITE_PEER_PATH: '/buzzerk',
  VITE_PEER_SECURE: 'false',
};

// PeerJS has default STUN and relay servers. Chromium runs the real games, so it reaches no outside host.
// The WebKit projects have no such block: do not give them a test with a real connection.
const LOCAL_ONLY = {
  args: [
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1, EXCLUDE *.local',
  ],
};

const IS_CI = Boolean(process.env.CI);
const CI_WORKERS = 2;
// Under the CI job limit, so that a run with many failures still ends in time to upload its report.
const CI_GLOBAL_TIMEOUT_MS = 20 * 60_000;

const ACCESSIBILITY_SPEC = /accessibility\.spec\.ts$/;
const PHONE_GAME_SPEC = /phone-game\.spec\.ts$/;

export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  forbidOnly: IS_CI,
  retries: IS_CI ? 1 : 0,
  ...(IS_CI
    ? {
        workers: CI_WORKERS,
        globalTimeout: CI_GLOBAL_TIMEOUT_MS,
        reporter: [['list'], ['github'], ['html', { open: 'never' }]],
      }
    : {}),
  use: {
    baseURL: 'http://localhost:5173/buzzerk/',
    trace: IS_CI ? 'retain-on-failure' : 'off',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'], launchOptions: LOCAL_ONLY },
    },
    {
      name: 'phone-small-webkit',
      use: { ...devices['iPhone SE (3rd gen)'] },
      testMatch: [ACCESSIBILITY_SPEC],
    },
    {
      name: 'phone-large-webkit',
      use: { ...devices['iPhone 15 Pro Max'] },
      testMatch: [ACCESSIBILITY_SPEC],
    },
    {
      name: 'phone-android-chromium',
      use: { ...devices['Pixel 5'], launchOptions: LOCAL_ONLY },
      testMatch: [ACCESSIBILITY_SPEC, PHONE_GAME_SPEC],
    },
  ],
  webServer: [
    {
      command: 'yarn dev --port 5173 --strictPort',
      url: 'http://localhost:5173/buzzerk/',
      reuseExistingServer: false,
      env: LOCAL_PEER_ENV,
    },
    {
      command: 'yarn peerserver',
      port: 9000,
      reuseExistingServer: false,
    },
  ],
});
