export type ReceiptId = string;

export function formatReceipt(receiptId: ReceiptId): string {
  return `Receipt ${receiptId}`;
}
