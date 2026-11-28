import { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
    appId: 'com.inftelekarbala.app',
    appName: 'InfTeleKarbala',
    webDir: 'dist',
    server: {
        url: 'https://khr-itpc.egov.iq',
        cleartext: true,
        androidScheme: 'https'
    }
};

export default config;
