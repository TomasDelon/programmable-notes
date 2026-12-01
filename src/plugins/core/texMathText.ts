/*
 * Inline tokenization adapted from micromark-extension-math 3.1.0, lib/math-text.js.
 * (The MIT License)
 *
 * Copyright (c) 2020 Titus Wormer <tituswormer@gmail.com>
 *
 * Permission is hereby granted, free of charge, to any person obtaining
 * a copy of this software and associated documentation files (the
 * 'Software'), to deal in the Software without restriction, including
 * without limitation the rights to use, copy, modify, merge, publish,
 * distribute, sublicense, and/or sell copies of the Software, and to
 * permit persons to whom the Software is furnished to do so, subject to
 * the following conditions:
 *
 * The above copyright notice and this permission notice shall be
 * included in all copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED 'AS IS', WITHOUT WARRANTY OF ANY KIND,
 * EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
 * MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT.
 * IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY
 * CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT,
 * TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE
 * SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
 */
import type {
  Code,
  Construct,
  State,
  Token,
  TokenizeContext,
} from 'micromark-util-types';

/** Keep the stock token types, opener guard and padding/data resolver. Within
 * math data, a TeX backslash escapes the next backslash or dollar. */
export function texMathText(
  standard: Construct,
  budgetFor: (parser: TokenizeContext['parser']) => { remaining: number },
  charge: (budget: { remaining: number }) => void,
): Construct {
  return {
    ...standard,
    tokenize(effects, ok, nok) {
      const budget = budgetFor(this.parser);
      let opening = 0;
      let closing = 0;
      let candidate: Token;
      function consume(code: Code) {
        charge(budget);
        effects.consume(code);
      }
      return start;
      function start(code: Code): State | undefined {
        effects.enter('mathText');
        effects.enter('mathTextSequence');
        return open(code);
      }
      function open(code: Code): State | undefined {
        if (code === 36) {
          consume(code);
          opening++;
          return open;
        }
        effects.exit('mathTextSequence');
        return between(code);
      }
      function between(code: Code): State | undefined {
        if (code === null) return nok(code);
        if (code === 36) {
          candidate = effects.enter('mathTextSequence');
          closing = 0;
          return close(code);
        }
        if (code === 32 || code === -3 || code === -4 || code === -5) {
          const type = code === 32 ? 'space' : 'lineEnding';
          effects.enter(type);
          consume(code);
          effects.exit(type);
          return between;
        }
        effects.enter('mathTextData');
        return data(code);
      }
      function data(code: Code): State | undefined {
        if (
          code === null ||
          code === 36 ||
          code === 32 ||
          code === -3 ||
          code === -4 ||
          code === -5
        ) {
          effects.exit('mathTextData');
          return between(code);
        }
        consume(code);
        return code === 92 ? escaped : data;
      }
      function escaped(code: Code): State | undefined {
        if (code !== 36 && code !== 92) return data(code);
        consume(code);
        return data;
      }
      function close(code: Code): State | undefined {
        if (code === 36) {
          closing++;
          consume(code);
          return close;
        }
        if (closing === opening) {
          effects.exit('mathTextSequence');
          effects.exit('mathText');
          return ok(code);
        }
        candidate.type = 'mathTextData';
        return data(code);
      }
    },
  };
}
