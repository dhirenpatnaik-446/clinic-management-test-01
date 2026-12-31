import app from '../server/app.js';

const handler = request => app.fetch(request);
export { handler as GET, handler as POST, handler as PUT, handler as PATCH, handler as DELETE };
