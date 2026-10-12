/* The server's door to the canonical customer greeting. The rule lives in /customer-greeting.mjs (no
   imports, shared with the Driver app's next release); this file only re-exports it so every server
   module keeps importing './customer-name.mjs'. Do not add rules here. */
export * from '../../customer-greeting.mjs';
