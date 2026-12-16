import react from '@vitejs/plugin-react';
import {defineConfig} from 'vite';

export default defineConfig({
    plugins: [react()],
    // amazon-cognito-identity-js pulls in the `buffer` polyfill, which reads Node's `global` at import time
    define: {global: 'globalThis'},
    server: {
        port: 5173,
    },
});
