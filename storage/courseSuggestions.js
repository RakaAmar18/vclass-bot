function key(value) {
  return String(value).normalize('NFKC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('id-ID');
}

function distance(left, right, maximum) {
  if (Math.abs(left.length - right.length) > maximum) return maximum + 1;
  let row = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let i = 1; i <= left.length; i++) {
    const next = [i];
    let minimum = i;
    for (let j = 1; j <= right.length; j++) {
      next[j] = Math.min(next[j - 1] + 1, row[j] + 1, row[j - 1] + (left[i - 1] === right[j - 1] ? 0 : 1));
      minimum = Math.min(minimum, next[j]);
    }
    if (minimum > maximum) return maximum + 1;
    row = next;
  }
  return row[right.length];
}

// Suggestions are display candidates only. Callers must require an explicit
// selection and re-run the original read against live group data afterward.
function suggestCourses(input, courses) {
  if (typeof input !== 'string' || !input.trim() || input.length > 160) return [];
  const query = key(input);
  const names = [...new Map(courses.filter((name) => typeof name === 'string' && name.trim() && name.length <= 160)
    .map((name) => [key(name), name])).values()];
  if (names.some((name) => key(name) === query)) return [];
  const compact = query.replace(/\s/g, '');
  if (compact.length < 5) return [];
  const maximum = compact.length < 8 ? 1 : 2;
  return names.map((course) => ({ course, distance: distance(compact, key(course).replace(/\s/g, ''), maximum) }))
    .filter((item) => item.distance <= maximum)
    .sort((a, b) => a.distance - b.distance || a.course.localeCompare(b.course, 'id-ID'))
    .slice(0, 3).map((item) => item.course);
}

module.exports = { suggestCourses };
