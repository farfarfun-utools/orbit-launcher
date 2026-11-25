use pinyin::ToPinyin;

fn is_word_boundary(chars: &[char], idx: usize) -> bool {
  if idx == 0 {
    return true;
  }
  matches!(
    chars[idx - 1],
    ' ' | '\t' | '-' | '_' | '.' | '/' | ':' | '(' | ')' | '[' | ']'
  )
}

pub fn to_pinyin_keys(text: &str) -> (String, String) {
  let mut full = String::with_capacity(text.len() * 2);
  let mut initials = String::with_capacity(text.len());
  let mut prev_is_alnum = false;

  for ch in text.chars() {
    if let Some(py) = ch.to_pinyin() {
      let plain = py.plain();
      full.push_str(plain);
      if let Some(first) = plain.chars().next() {
        initials.push(first);
      }
      prev_is_alnum = false;
    } else if ch.is_alphanumeric() {
      let lower = ch.to_ascii_lowercase();
      full.push(lower);
      if !prev_is_alnum {
        initials.push(lower);
      }
      prev_is_alnum = true;
    } else {
      prev_is_alnum = false;
    }
  }

  (full, initials)
}

/// Maps each character in `target` to its UTF-16 code unit offset (matching JS String indices).
fn utf16_offsets(target: &str) -> Vec<usize> {
  let mut offsets = Vec::with_capacity(target.chars().count() + 1);
  let mut pos = 0usize;
  for ch in target.chars() {
    offsets.push(pos);
    pos += ch.len_utf16();
  }
  offsets.push(pos);
  offsets
}

fn merge_ranges(mut ranges: Vec<(usize, usize)>) -> Vec<(usize, usize)> {
  if ranges.is_empty() {
    return ranges;
  }
  ranges.sort_by_key(|r| r.0);
  let mut merged: Vec<(usize, usize)> = vec![ranges[0]];
  for (start, end) in ranges.into_iter().skip(1) {
    let last = merged.last_mut().unwrap();
    if start <= last.1 {
      last.1 = last.1.max(end);
    } else {
      merged.push((start, end));
    }
  }
  merged
}

/// Match `term` (already lowercased) against `target` supporting:
/// 1) Direct exact / prefix / word-boundary / substring match
/// 2) Chinese Pinyin full-spelling & initial-letter match (mapping highlights back to original Hanzi!)
/// 3) Dense fuzzy subsequence match
pub fn match_text_with_pinyin(target: &str, raw_term: &str) -> Option<(i32, Vec<(usize, usize)>)> {
  let term = raw_term.trim().to_lowercase();
  if term.is_empty() || target.is_empty() {
    return None;
  }

  let target_chars: Vec<char> = target.chars().collect();
  let lower_chars: Vec<char> = target_chars
    .iter()
    .flat_map(|c| c.to_lowercase())
    .collect();
  let term_chars: Vec<char> = term.chars().collect();
  let offsets = utf16_offsets(target);

  // Fast direct substring search on char slices (safe when char count matches lower_chars)
  if target_chars.len() == lower_chars.len() {
    if let Some(pos) = find_subslice(&lower_chars, &term_chars) {
      let score = if lower_chars.len() == term_chars.len() {
        120
      } else if pos == 0 {
        100
      } else if is_word_boundary(&lower_chars, pos) {
        85
      } else {
        65
      };
      let start_u16 = offsets[pos];
      let end_u16 = offsets[pos + term_chars.len()];
      return Some((score, vec![(start_u16, end_u16)]));
    }
  } else {
    let lower_str = target.to_lowercase();
    if let Some(byte_idx) = lower_str.find(&term) {
      let score = if lower_str.len() == term.len() {
        120
      } else if byte_idx == 0 {
        100
      } else {
        65
      };
      return Some((score, vec![]));
    }
  }

  // Pinyin matching when query is ASCII letters/digits and target contains Hanzi
  let is_ascii_query = term_chars.iter().all(|c| c.is_ascii_alphanumeric());
  let has_hanzi = target_chars.iter().any(|c| c.to_pinyin().is_some());

  if is_ascii_query && has_hanzi {
    // Build per-token pinyin mapping: (char_index_in_target, plain_pinyin_string)
    let mut tokens: Vec<(usize, String)> = Vec::with_capacity(target_chars.len());
    for (idx, &ch) in target_chars.iter().enumerate() {
      if let Some(py) = ch.to_pinyin() {
        tokens.push((idx, py.plain().to_string()));
      } else if ch.is_ascii_alphanumeric() {
        tokens.push((idx, ch.to_ascii_lowercase().to_string()));
      }
    }

    // 2a. Initials match (e.g. "jtb" -> "剪贴板历史", "sysd" -> "算有所得")
    let initials_chars: Vec<char> = tokens
      .iter()
      .filter_map(|(_, s)| s.chars().next())
      .collect();
    if let Some(pos) = find_subslice(&initials_chars, &term_chars) {
      let score = if pos == 0 && initials_chars.len() == term_chars.len() {
        112
      } else if pos == 0 {
        95
      } else {
        76
      };
      let ranges: Vec<(usize, usize)> = (pos..pos + term_chars.len())
        .map(|i| {
          let ci = tokens[i].0;
          (offsets[ci], offsets[ci + 1])
        })
        .collect();
      return Some((score, merge_ranges(ranges)));
    }

    // 2b. Full pinyin / syllable prefix match (e.g. "jiantieban", "suanyou", "jsongf")
    if let Some((start_tok, end_tok, full_match)) = match_pinyin_syllables(&tokens, &term) {
      let score = if start_tok == 0 && full_match {
        108
      } else if start_tok == 0 {
        92
      } else {
        74
      };
      let ranges: Vec<(usize, usize)> = (start_tok..end_tok)
        .map(|i| {
          let ci = tokens[i].0;
          (offsets[ci], offsets[ci + 1])
        })
        .collect();
      return Some((score, merge_ranges(ranges)));
    }
  }

  // 3. Dense fuzzy subsequence match
  if term_chars.len() >= 2 && target_chars.len() == lower_chars.len() {
    let mut positions = Vec::with_capacity(term_chars.len());
    let mut cursor = 0usize;
    for &tc in &term_chars {
      let mut found = None;
      for (i, &lc) in lower_chars.iter().enumerate().skip(cursor) {
        if lc == tc {
          found = Some(i);
          break;
        }
      }
      let idx = found?;
      positions.push(idx);
      cursor = idx + 1;
    }

    let mut consecutive = 0i32;
    let mut boundaries = 0i32;
    for i in 0..positions.len() {
      if i > 0 && positions[i] == positions[i - 1] + 1 {
        consecutive += 1;
      }
      if is_word_boundary(&lower_chars, positions[i]) {
        boundaries += 1;
      }
    }
    let span = (positions[positions.len() - 1] - positions[0] + 1) as f64;
    let density = (term_chars.len() as f64) / span;
    if density < 0.28 && (boundaries as usize) < term_chars.len().div_ceil(2) {
      return None;
    }
    let score = (25.0 + (consecutive as f64) * 6.0 + (boundaries as f64) * 8.0 + density * 20.0)
      .round() as i32;
    let ranges: Vec<(usize, usize)> = positions
      .into_iter()
      .map(|ci| (offsets[ci], offsets[ci + 1]))
      .collect();
    return Some((score, merge_ranges(ranges)));
  }

  None
}

fn find_subslice(haystack: &[char], needle: &[char]) -> Option<usize> {
  if needle.is_empty() || needle.len() > haystack.len() {
    return None;
  }
  haystack.windows(needle.len()).position(|w| w == needle)
}

/// Matches a query string across contiguous pinyin tokens where each token can match
/// either its full pinyin, its first letter (initial), or a prefix (for the last matched token).
fn match_pinyin_syllables(tokens: &[(usize, String)], query: &str) -> Option<(usize, usize, bool)> {
  fn dfs(tokens: &[(usize, String)], idx: usize, rem: &str) -> Option<usize> {
    if rem.is_empty() {
      return Some(idx);
    }
    if idx >= tokens.len() {
      return None;
    }
    let syl = tokens[idx].1.as_str();
    // Try full syllable match
    if let Some(rest) = rem.strip_prefix(syl) {
      if let Some(end) = dfs(tokens, idx + 1, rest) {
        return Some(end);
      }
    }
    // Try partial prefix match if `rem` finishes inside this syllable
    if syl.starts_with(rem) {
      return Some(idx + 1);
    }
    // Try single initial letter match when syllable length > 1
    if syl.len() > 1 {
      let first = &syl[..1];
      if let Some(rest) = rem.strip_prefix(first) {
        if let Some(end) = dfs(tokens, idx + 1, rest) {
          return Some(end);
        }
      }
    }
    None
  }

  for start in 0..tokens.len() {
    if let Some(end) = dfs(tokens, start, query) {
      let full_match = start == 0 && end == tokens.len();
      return Some((start, end, full_match));
    }
  }
  None
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn pinyin_keys_basic() {
    let (full, initials) = to_pinyin_keys("剪贴板历史");
    assert_eq!(full, "jiantiebanlishi");
    assert_eq!(initials, "jtbls");
  }

  #[test]
  fn matches_initials_and_full_pinyin_with_ranges() {
    let (score_init, ranges_init) = match_text_with_pinyin("剪贴板历史", "jtb").unwrap();
    assert!(score_init >= 90);
    assert_eq!(ranges_init, vec![(0, 3)]);

    let (score_full, ranges_full) = match_text_with_pinyin("算有所得", "suanyousuode").unwrap();
    assert!(score_full >= 100);
    assert_eq!(ranges_full, vec![(0, 4)]);

    let (score_mix, ranges_mix) = match_text_with_pinyin("JSON工坊", "jsongf").unwrap();
    assert!(score_mix >= 90);
    assert_eq!(ranges_mix, vec![(0, 6)]);
  }
}
