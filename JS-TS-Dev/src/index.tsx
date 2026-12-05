import { useState } from 'react';
import { render, useApp } from 'ink';
import dotenv from 'dotenv';
import { AuthScreen, AuthService } from './auth.js';
import { Dashboard } from './dashboard.js';
dotenv.config({ quiet: true });
const auth = new AuthService();
function App() {
    const { exit } = useApp();
    const [loggedIn, setLoggedIn] = useState(false);
    if (!loggedIn) return <AuthScreen auth={auth} onLogin={() => setLoggedIn(true)} />;
    return <Dashboard onQuit={() => exit()} onLogout={() => auth.logout().then(() => setLoggedIn(false))} />
}
if (process.stdout.isTTY) process.stdout.write('\x1b[?1049h\x1b[H');
try {
    await render(<App />).waitUntilExit();
} finally {
    if (process.stdout.isTTY) process.stdout.write('\x1b[?1049l');
}
process.exit(0);
