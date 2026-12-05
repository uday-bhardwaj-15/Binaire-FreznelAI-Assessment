import { useState } from 'react';
import { Box, Text, useApp, useInput } from 'ink';
import { getApps, initializeApp } from 'firebase/app';
import { createUserWithEmailAndPassword, getAuth, signInWithEmailAndPassword, signOut } from 'firebase/auth';

export class AuthService {
    private get auth() {
        const env = process.env;
        return getAuth(getApps()[0] ?? initializeApp({
            apiKey: env.FIREBASE_API_KEY,
            authDomain: env.FIREBASE_AUTH_DOMAIN,
            projectId: env.FIREBASE_PROJECT_ID,
            appId: env.FIREBASE_APP_ID
        }))
    }
    signIn = async (email: string, pass: string) => signInWithEmailAndPassword(this.auth, email.trim(), pass)
    signUp = async (email: string, pass: string) => createUserWithEmailAndPassword(this.auth, email.trim(), pass)
    logout = async () => signOut(this.auth)
}
export function AuthScreen({ auth, onLogin }: { auth: AuthService; onLogin: () => void }) {
    const { exit } = useApp()
    const [signup, setSignup] = useState(false);
    const [values, setValues] = useState(['', '', '']);
    const [focus, setFocus] = useState(0);
    const [status, setStatus] = useState('  ');
    const labels = signup ? ['Email', 'Password', 'Confirm'] : ['Email', 'Password'];
    async function submit() {
        const [email, pass, confirm] = values;
        if (signup && pass !== confirm) return setStatus("password not matched")
        setStatus('working..')
        try {
            await (signup ? auth.signUp(email, pass) : auth.signIn(email, pass))
            onLogin()
        } catch (e: any) {
            setStatus(e.code ?? e.message)
        }
    }

    const edit = (change: (v: string) => string) => setValues(all => all.map((v, i) => (i === focus ? change(v) : v)))
    useInput((input, key) => {
        if (key.escape) exit();
        else if (key.ctrl && input === 's') { setSignup(!signup); setFocus(0); setStatus(''); }
        else if (key.tab || key.downArrow) setFocus((focus + 1) % labels.length);
        else if (key.upArrow) setFocus((focus + labels.length - 1) % labels.length);
        else if (key.return) focus < labels.length - 1 ? setFocus(focus + 1) : submit();
        else if (key.backspace || key.delete) edit(v => v.slice(0, -1));
        else if (!key.ctrl && !key.meta) edit(v => v + input);
    })
    return (
        <Box flexDirection="column" borderStyle="round" borderColor="cyan" paddingX={2} width={60}>
            <Text bold color="cyan">{signup ? 'SIGN UP' : 'SIGN IN'}</Text>
            {labels.map((label, i) => (
                <Text key={label} color={i === focus ? 'cyan' : 'gray'}>
                    {label.padEnd(10)}{i ? '*'.repeat(values[i].length) : values[i]}{i === focus ? '_' : ''}
                </Text>
            ))}
            <Text color="yellow">{status || ' '}</Text>
            <Text dimColor>Enter submit - Tab next - Ctrl+S {signup ? 'sign in' : 'sign up'} - Esc quit</Text>
        </Box>
    )
}