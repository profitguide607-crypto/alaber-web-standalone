export type CatalogUploadInput = {
  fileName: string;
  mimeType: string;
  byteSize: number;
  width?: number;
  height?: number;
  altText?: string;
};
