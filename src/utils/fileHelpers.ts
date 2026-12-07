export interface EncodedFile {
  base64: string;
  mimeType: string;
  fileName: string;
  previewUrl?: string;
}

/**
 * Reads an image (compressed cleanly to max 1600px JPEG for fast mobile upload)
 * or PDF as base64 ready for Gemini inlineData.
 */
export async function prepareFileForAI(file: File): Promise<EncodedFile> {
  if (file.type === 'application/pdf') {
    if (file.size > 15 * 1024 * 1024) {
      throw new Error('PDF file exceeds 15 MB. Please upload a smaller chapter excerpt.');
    }
    const base64 = await fileToBase64(file);
    return {
      base64,
      mimeType: 'application/pdf',
      fileName: file.name,
    };
  }

  if (file.type.startsWith('image/')) {
    const { base64, dataUrl } = await compressImage(file, 1600, 0.85);
    return {
      base64,
      mimeType: 'image/jpeg',
      fileName: file.name,
      previewUrl: dataUrl,
    };
  }

  throw new Error('Unsupported file type. Please upload an image (JPG/PNG/WebP) or PDF.');
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      const commaIdx = result.indexOf(',');
      resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
    };
    reader.onerror = () => reject(new Error('Failed to read file.'));
    reader.readAsDataURL(file);
  });
}

function compressImage(
  file: File,
  maxDimension: number,
  quality: number
): Promise<{ base64: string; dataUrl: string }> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      URL.revokeObjectURL(url);
      let { width, height } = img;
      if (width > maxDimension || height > maxDimension) {
        if (width > height) {
          height = Math.round((height * maxDimension) / width);
          width = maxDimension;
        } else {
          width = Math.round((width * maxDimension) / height);
          height = maxDimension;
        }
      }
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        reject(new Error('Could not process image.'));
        return;
      }
      ctx.drawImage(img, 0, 0, width, height);
      const dataUrl = canvas.toDataURL('image/jpeg', quality);
      const commaIdx = dataUrl.indexOf(',');
      resolve({
        dataUrl,
        base64: commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl,
      });
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Could not decode image file.'));
    };
    img.src = url;
  });
}
