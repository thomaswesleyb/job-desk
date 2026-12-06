// Fill these in once; see README.md → "One-time Google setup". Neither value is a secret.

// OAuth 2.0 Client ID (type "Web application") from Google Cloud Console → APIs & Services → Credentials.
export const CLIENT_ID = "158303830564-dpidn4icopqpr9kuo84p4ah4l4puvab1.apps.googleusercontent.com";

// The ID in the sheet's URL: https://docs.google.com/spreadsheets/d/<SHEET_ID>/edit
export const SHEET_ID = "1xq2D22Txroa63NJOm0kAp9vS84xwMBS8rxtjEozVoBU";

// The Drive file the daily workflow writes federal postings to: https://drive.google.com/file/d/<ID>/view
// Leave empty to use only a local site/usajobs.json. See README.md → "Federal postings in Drive".
export const USAJOBS_FILE_ID = "1NfvQ4la6e5cx_DLuUB0mNdKkhceONKJc";

// The Drive file the daily workflow writes the day's news to, shown in the News tab.
// Leave empty to hide that section. See README.md → "Daily email".
export const NEWS_FILE_ID = "1f7QZ7xfqijSdjdNUsCtZN1Fgc9JPyuQm";
