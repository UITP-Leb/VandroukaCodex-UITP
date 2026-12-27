/** For answers without a JSON body: a proxy may refuse a large file before the application sees it. */
export function uploadFailureText(status: number): string {
  return status === 413 ? "Сервер не принимает файлы такого размера." : "Не удалось загрузить файл";
}
