# Publishing a template sheet

A template lets another course start with one click: they open a **Make a copy** link and get the
sheet with the whole script already attached, so they can skip README step 2.

## Making one (once, by whoever maintains the template)

1. Create a fresh sheet with the script, using way A or C in the README (`npm run script:create
   "Course Portal template"`). Do **not** run *Set up this sheet*: a template must carry no admin,
   no secret and no data.
2. Check that the Course Portal menu appears when you reload the sheet.
3. Click **Share › General access › Anyone with the link › Viewer**.
4. Take the sheet's link and replace `/edit…` at the end with `/copy`:

   `https://docs.google.com/spreadsheets/d/<SHEET_ID>/copy`

   Anyone opening that link is offered **Make a copy**, and the copy includes the script.
5. Put the link in your README or course handbook.

## What the copy gets

- **Included:** all four script files, `appsscript.json` (with its permissions and the Classroom
  service) and the menu.
- **Not included:** script properties, so no API secret, no admins, no course details and no roll
  list. Every copy starts empty. Its owner runs *Course Portal › Set up this sheet*, then follows
  README step 3 onwards.

## Keeping it current

After a new release, open the template's script and paste in the new `.gs` files, or run
`npm run script:push` from a folder linked to it. Copies made earlier are not changed; their owners
update with `npm run update` or by pasting the files.
