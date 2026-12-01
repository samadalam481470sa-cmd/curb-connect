export function fileAsBase64(file: File, failureMessage = 'The selected file could not be read.') {
  return new Promise<string>((resolve, reject) => {
    const stream = new FileReader();
    stream.onload = () => {
      const raw = typeof stream.result === 'string' ? stream.result.split(',')[1] : undefined;
      if (raw) resolve(raw);
      else reject(new Error(failureMessage));
    };
    stream.onerror = () => reject(new Error(failureMessage));
    stream.readAsDataURL(file);
  });
}
