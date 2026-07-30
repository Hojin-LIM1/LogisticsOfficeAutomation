/* eslint-disable @typescript-eslint/no-explicit-any */
declare module "xlsx-populate" {
  const XlsxPopulate: {
    fromDataAsync(data: ArrayBuffer): Promise<any>;
  };
  export default XlsxPopulate;
}

declare module "xlsx-populate/browser/xlsx-populate-no-encryption.min.js" {
  const XlsxPopulate: {
    fromDataAsync(data: ArrayBuffer): Promise<any>;
  };
  export default XlsxPopulate;
}
