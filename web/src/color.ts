// The existing picker stores rgba(), while a native color input expects hex.
export function pickerColor(value: string) {
    const rgb = /^rgba?\(\s*(\d+),\s*(\d+),\s*(\d+)/i.exec(value);
    return rgb
        ? '#' +
              rgb
                  .slice(1)
                  .map((part) => Number(part).toString(16).padStart(2, '0'))
                  .join('')
        : /^#[\da-f]{6}$/i.test(value)
          ? value
          : '#000000';
}

// The original page splits the text color on commas to style its checkboxes.
// Resolve hex, named colors and modern rgb() syntax before writing the shared file.
export function storedColor(input: string) {
    if (!CSS.supports('color', input)) return;
    const sample = document.createElement('span');
    sample.style.color = input;
    document.body.append(sample);
    const color = getComputedStyle(sample).color;
    sample.remove();
    if (color.startsWith('rgb(')) return 'rgba(' + color.slice(4, -1) + ', 1)';
    if (color.startsWith('rgba(')) return color;
}
