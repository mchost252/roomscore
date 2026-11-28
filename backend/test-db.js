const { Client } = require('pg');
if (!process.env.DATABASE_URL) {
  console.error('DATABASE_URL is required');
  process.exit(1);
}
const client = new Client({
  connectionString: process.env.DATABASE_URL
});
client.connect()
  .then(() => {
    console.log('Connected successfully!');
    return client.end();
  })
  .catch(() => {
    console.error('Database connection failed');
    process.exitCode = 1;
  });
