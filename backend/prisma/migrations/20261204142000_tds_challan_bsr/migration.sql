-- Challan 281 identifiers needed to file the 26Q: bank branch BSR code and challan serial number.
ALTER TABLE "tds_remittances" ADD COLUMN "bsrCode" VARCHAR(7);
ALTER TABLE "tds_remittances" ADD COLUMN "challanSerialNo" VARCHAR(5);
