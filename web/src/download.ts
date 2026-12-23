export function downloadFile(name: string, file: Blob) {
    const link = document.createElement('a');
    link.download = name;
    link.href = URL.createObjectURL(file);
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 0);
}
