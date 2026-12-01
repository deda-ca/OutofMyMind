import z from 'zod';

import { BuiltInProvider, ToolFailure, defineTool, type Tool } from './tool.ts';

const FUNCTIONS: Record<string, { min: number; max: number; run: (...values: number[]) => number }> = {
    sqrt: { min: 1, max: 1, run: Math.sqrt },
    cbrt: { min: 1, max: 1, run: Math.cbrt },
    abs: { min: 1, max: 1, run: Math.abs },
    floor: { min: 1, max: 1, run: Math.floor },
    ceil: { min: 1, max: 1, run: Math.ceil },
    /** round(x) or round(x, digits). */
    round: { min: 1, max: 2, run: (value, digits = 0) => Math.round(value * 10 ** digits) / 10 ** digits },
    ln: { min: 1, max: 1, run: Math.log },
    log: { min: 1, max: 1, run: Math.log10 },
    exp: { min: 1, max: 1, run: Math.exp },
    sin: { min: 1, max: 1, run: Math.sin },
    cos: { min: 1, max: 1, run: Math.cos },
    tan: { min: 1, max: 1, run: Math.tan },
    min: { min: 1, max: 100, run: Math.min },
    max: { min: 1, max: 100, run: Math.max }
};

const CONSTANTS: Record<string, number> = { pi: Math.PI, e: Math.E };

/** The longest expression. */
const EXPRESSION_MAX = 1000;

/**
 * Works out an arithmetic expression, without `eval`: numbers, `+ - * / % ^` (power, right to left), brackets, the
 * functions in `FUNCTIONS` and the constants `pi` and `e`. `×`, `÷` and `**` are read as `*`, `/` and `^`. Throws
 * `ToolFailure` with what is wrong.
 */
export function evaluate(expression: string): number {
    const text = expression.replace(/×/g, '*').replace(/÷/g, '/').replace(/\*\*/g, '^').replace(/−/g, '-');
    let at = 0;

    const space = () => {
        while (at < text.length && /\s/.test(text[at]!)) at++;
    };
    const fail = (message: string): never => {
        throw new ToolFailure(`${message} (at character ${at + 1} of "${expression}").`);
    };
    const peek = () => {
        space();
        return text[at];
    };
    const take = (char: string) => {
        if (peek() !== char) return false;
        at++;
        return true;
    };

    const sum = (): number => {
        let value = product();
        for (;;) {
            if (take('+')) value += product();
            else if (take('-')) value -= product();
            else return value;
        }
    };
    const product = (): number => {
        let value = unary();
        for (;;) {
            if (take('*')) value *= unary();
            else if (take('/')) {
                const divisor = unary();
                if (divisor === 0) fail('Division by zero');
                value /= divisor;
            } else if (take('%')) {
                const divisor = unary();
                if (divisor === 0) fail('Division by zero');
                value %= divisor;
            } else return value;
        }
    };
    // -2^2 is -(2^2), as on paper.
    const unary = (): number => {
        if (take('-')) return -unary();
        if (take('+')) return unary();
        return power();
    };
    const power = (): number => {
        const base = primary();
        return take('^') ? base ** unary() : base;
    };
    const primary = (): number => {
        const char = peek();
        if (char === undefined) return fail('The expression ends too soon');
        if (take('(')) {
            const value = sum();
            if (!take(')')) fail('A bracket is not closed');
            return value;
        }
        const number = /^(?:\d[\d_]*(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/.exec(text.slice(at));
        if (number) {
            at += number[0].length;
            return Number(number[0].replace(/_/g, ''));
        }
        const word = /^[a-zA-Z]+/.exec(text.slice(at));
        if (word) {
            const name = word[0].toLowerCase();
            at += word[0].length;
            if (name in CONSTANTS && peek() !== '(') return CONSTANTS[name]!;
            const fn = FUNCTIONS[name];
            if (!fn) return fail(`"${word[0]}" is not a function or constant this knows`);
            if (!take('(')) return fail(`${name} needs its arguments in brackets`);
            const values = [sum()];
            while (take(',')) values.push(sum());
            if (!take(')')) fail('A bracket is not closed');
            if (values.length < fn.min || values.length > fn.max) fail(`${name} takes ${fn.min === fn.max ? fn.min : `${fn.min} to ${fn.max}`} argument${fn.max === 1 ? '' : 's'}`);
            return fn.run(...values);
        }
        return fail(`Unexpected "${char}"`);
    };

    if (text.length > EXPRESSION_MAX) throw new ToolFailure(`The expression is too long (over ${EXPRESSION_MAX} characters).`);
    const value = sum();
    if (peek() !== undefined) fail(`Unexpected "${peek()}"`);
    if (!Number.isFinite(value)) throw new ToolFailure(`"${expression}" has no finite answer.`);
    return value;
}

/** A result as the model reads it: an integer as it is, else 12 significant digits without trailing zeros. */
export function formatNumber(value: number): string {
    if (Number.isInteger(value) && Math.abs(value) < Number.MAX_SAFE_INTEGER) return String(value);
    return String(Number(value.toPrecision(12)));
}

/** 🧮 Calculator (docs/tools.md, Built-in tools): arithmetic, done right. */
export class CalculatorProvider extends BuiltInProvider {
    readonly id = 'calculator';
    readonly name = 'Calculator';
    readonly icon = '🧮';
    readonly description = 'Works out arithmetic exactly: sums, percentages, powers, square roots and the like.';
    readonly instructions = 'Use calculator__calculate for any arithmetic beyond the trivial, rather than working it out yourself.';

    protected makeTools(): Tool[] {
        return [
            defineTool({
                name: 'calculate',
                effect: 'read',
                description:
                    'Works out an arithmetic expression. Operators: + - * / % (remainder) ^ (power), brackets. Functions: sqrt, cbrt, abs, round(x, digits), floor, ceil, ln, log (base 10), exp, sin, cos, tan (radians), min, max. Constants: pi, e. For 15% of 80 write 0.15 * 80.',
                args: z.object({ expression: z.string().min(1).max(EXPRESSION_MAX).describe('The expression, e.g. "(1200 * 0.15) + sqrt(16)".') }),
                run: async ({ expression }) => `${expression} = ${formatNumber(evaluate(expression))}`
            })
        ];
    }
}
