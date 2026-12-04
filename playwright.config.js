import { defineConfig } from '@playwright/test';

export default defineConfig({
    testDir: './tests',
    testMatch: '**/*.spec.js',
    timeout: 15000,
    use: {
        baseURL: 'http://localhost:8787',
        headless: true,
        launchOptions: { executablePath: process.env.GITHUB_ACTIONS ? undefined : '/opt/pw-browsers/chromium' },
    },
    webServer: {
        command: 'python3 -m http.server 8787',
        url: 'http://localhost:8787',
        reuseExistingServer: !process.env.CI,
        timeout: 10000,
    },
    reporter: [['list']],
});
