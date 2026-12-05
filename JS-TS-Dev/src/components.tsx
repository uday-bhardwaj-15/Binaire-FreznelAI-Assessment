import type { ReactNode } from 'react';
import { Box, Text } from 'ink';
import { ProgressBar, ThemeProvider, defaultTheme, extendTheme } from '@inkjs/ui';
import Canvas from 'drawille';
import chroma from 'chroma-js';
import prettyBytes from 'pretty-bytes';
import cliBoxes from 'cli-boxes';

const heatScale = chroma.scale(['#79c276', '#d9b85b', '#d9844e', '#d9534f']).domain([0, 100]);
export const heat = (p: number) => heatScale(Math.min(100, Math.max(0, p || 0))).hex();
export const na = (v: number | null | undefined, unit = '') => (v == null ? 'N/A' : Math.round(v) + unit);
export const bytes = (n: number | null | undefined) =>
    n == null ? 'N/A' : prettyBytes(n, { binary: true, maximumFractionDigits: n < 1024 ** 2 ? 0 : 1 });


const Hot = ({ s }: { s: string }) => (
    <Text color="white">
        {s.split('^').map((part, i) => (i ? <Text key={i}><Text color="#e06c75">{part[0]}</Text>{part.slice(1)}</Text> : part))}
    </Text>
);

const boxChars = cliBoxes.single;

function Edge({ w, top, color, left = '', mid = '', right = '' }: { w: number; top: boolean; color: string; left?: string; mid?: string; right?: string }) {
    const len = (s: string) => s.replaceAll('^', '').length;
    const line = (n: number) => boxChars.top.repeat(Math.max(0, n));
    const gap = Math.max(0, Math.floor((w - 2 - len(mid)) / 2) - len(left));
    const start = top ? boxChars.topLeft : boxChars.bottomLeft;
    const end = top ? boxChars.topRight : boxChars.bottomRight;
    return (
        <Box width={w} height={1}>
            <Text color={color} wrap="truncate">
                {start}<Hot s={left} />{line(gap)}<Hot s={mid} />{line(w - 2 - len(left) - gap - len(mid) - len(right))}<Hot s={right} />{end}
            </Text>
        </Box>
    );
}

interface PanelProps { w: number; h: number; color: string; title: string; mid?: string; right?: string; foot?: string; count?: string; children?: ReactNode }

export const Panel = ({ w, h, color, title, mid, right, foot, count, children }: PanelProps) => (
    <Box flexDirection="column" width={w} height={h}>
        <Edge w={w} top color={color} left={title} mid={mid} right={right} />
        <Box width={w} height={h - 2} flexDirection="column" overflow="hidden" borderStyle="single" borderColor={color} borderTop={false} borderBottom={false}>
            {children}
        </Box>
        <Edge w={w} top={false} color={color} left={foot} right={count} />
    </Box>
);

export const Meter = ({ pct = 0, w, color }: { pct?: number; w: number; color?: string }) => {
    const width = Math.max(0, w);
    if (width === 0) return null;
    const barTheme = extendTheme(defaultTheme, {
        components: {
            ProgressBar: {
                styles: {
                    container: () => ({ width, minWidth: 0 }),
                    completed: () => ({ color: color ?? heat(pct) }),
                    remaining: () => ({ color: '#404048' }),
                },
            },
        },
    });
    return (
        <Box width={width} height={1}>
            <ThemeProvider theme={barTheme}>
                <ProgressBar value={Math.min(100, Math.max(0, pct || 0))} />
            </ThemeProvider>
        </Box>
    );
};


export function Graph({ data, w, h, color, max = 100, down = false }: { data: number[]; w: number; h: number; color: string; max?: number; down?: boolean }) {
    if (w <= 0 || h <= 0) return null;
    const cw = w * 2;
    const ch = h * 4;
    const canvas = new Canvas(cw, ch);
    const scale = max > 0 ? max : 100;

    [...Array<number>(cw).fill(0), ...data].slice(-cw).forEach((val, x) => {
        const dots = Math.ceil(Math.min(Math.max(val || 0, 0) / scale, 1) * ch);
        for (let d = 0; d < dots; d++) canvas.set(x, down ? d : ch - 1 - d);
    });

    const rows = canvas.frame().slice(1, -1).split('\n');
    return <Box flexDirection="column" height={h}>{rows.map((row, i) => <Text key={i} color={color}>{row}</Text>)}</Box>;
}
