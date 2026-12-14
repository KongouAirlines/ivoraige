// SPDX-License-Identifier: MIT
// Copyright (c) 2026 ivoraige contributors; see LICENSE for the full notice.

// Only text made entirely of numbers and mathematical punctuation is safe to
// carry across languages. Letters, units and labels need translation context.
export const isPlainMath = text => typeof text === 'string' &&
  /\p{N}/u.test(text) &&
  /^[\p{N}\p{Sm}\s.,+\-*/×÷−=<>≤≥≈≠±∞∑∫√^_%(){}\[\]|:;]+$/u.test(text)
