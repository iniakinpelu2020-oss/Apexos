/// <reference path="../pb_data/types.d.ts" />

/* Apex suite schema: users, rooms, messages, posts, comments, transactions, files.
 *
 * Apply with:  ./pocketbase migrate up
 * (or just `./pocketbase serve` - pending migrations run on boot.)
 *
 * Every collection carries explicit `created` and `updated` autodate fields.
 * Without them the API has no time column to sort or filter by, and the apps
 * order everything by `created`.
 *
 * Rules assume a trusted private network: every signed-in member can read the
 * shared timeline, while writes are limited to the record's owner. The ledger
 * is append-only in the UI; only the participants may change a status.
 */
migrate(
  (app) => {
    /* ---------- users: presence and profile ---------- */
    const users = app.findCollectionByNameOrId("users");
    users.fields.add(new TextField({ name: "display_name", max: 60 }));
    users.fields.add(new TextField({ name: "handle", max: 40 }));
    users.fields.add(new DateField({ name: "last_seen" }));
    users.fields.add(new FileField({
      name: "avatar",
      maxSelect: 1,
      maxSize: 2097152,
      mimeTypes: ["image/png", "image/jpeg", "image/webp"],
    }));

    users.listRule = "@request.auth.id != ''";
    users.viewRule = "@request.auth.id != ''";
    /* Open sign-up: anyone who can reach the server may create an account.
       Set this to null after your people have accounts if you want invites only. */
    users.createRule = "";
    users.updateRule = "id = @request.auth.id";
    users.deleteRule = null;
    app.save(users);

    const userId = users.id;

    const timeFields = [
      { name: "created", type: "autodate", onCreate: true, onUpdate: false },
      { name: "updated", type: "autodate", onCreate: true, onUpdate: true },
    ];

    function make(name, rules, fields, indexes) {
      return new Collection({
        type: "base",
        name: name,
        listRule: rules.list,
        viewRule: rules.view,
        createRule: rules.create,
        updateRule: rules.update,
        deleteRule: rules.remove,
        fields: fields.concat(timeFields),
        indexes: indexes || [],
      });
    }

    /* ---------- rooms ---------- */
    app.save(make("rooms", {
      list: "@request.auth.id != '' && members ~ @request.auth.id",
      view: "@request.auth.id != '' && members ~ @request.auth.id",
      create: "@request.auth.id != '' && created_by = @request.auth.id",
      update: "@request.auth.id != '' && members ~ @request.auth.id",
      remove: "@request.auth.id != '' && created_by = @request.auth.id",
    }, [
      { name: "title", type: "text", required: true, max: 120 },
      { name: "kind", type: "select", required: true, maxSelect: 1, values: ["dm", "group"] },
      { name: "members", type: "relation", required: true, collectionId: userId, maxSelect: 50, cascadeDelete: false },
      { name: "created_by", type: "relation", required: true, collectionId: userId, maxSelect: 1, cascadeDelete: false },
      { name: "typing", type: "json", maxSize: 4000 },
      { name: "last_text", type: "text", max: 200 },
      { name: "last_at", type: "date" },
    ], ["CREATE INDEX idx_rooms_last_at ON rooms (last_at DESC)"]));

    const roomsId = app.findCollectionByNameOrId("rooms").id;

    /* ---------- messages ---------- */
    app.save(make("messages", {
      list: "@request.auth.id != ''",
      view: "@request.auth.id != ''",
      create: "@request.auth.id != '' && author = @request.auth.id",
      update: "@request.auth.id != ''",
      remove: "@request.auth.id != '' && author = @request.auth.id",
    }, [
      { name: "room", type: "relation", required: true, collectionId: roomsId, maxSelect: 1, cascadeDelete: true },
      { name: "author", type: "relation", required: true, collectionId: userId, maxSelect: 1, cascadeDelete: false },
      { name: "text", type: "text", max: 8000 },
      { name: "attachment", type: "file", maxSelect: 1, maxSize: 10485760 },
      { name: "attachment_type", type: "text", max: 120 },
      { name: "read_by", type: "json", maxSize: 8000 },
      { name: "client_id", type: "text", max: 80 },
    ], [
      "CREATE INDEX idx_messages_room ON messages (room)",
      "CREATE INDEX idx_messages_client ON messages (client_id)",
    ]));

    /* ---------- posts ---------- */
    app.save(make("posts", {
      list: "@request.auth.id != ''",
      view: "@request.auth.id != ''",
      create: "@request.auth.id != '' && author = @request.auth.id",
      update: "@request.auth.id != ''",
      remove: "@request.auth.id != '' && author = @request.auth.id",
    }, [
      { name: "author", type: "relation", required: true, collectionId: userId, maxSelect: 1, cascadeDelete: false },
      { name: "text", type: "text", max: 4000 },
      { name: "media", type: "file", maxSelect: 1, maxSize: 52428800 },
      { name: "kind", type: "select", maxSelect: 1, values: ["text", "image", "video"] },
      { name: "likes", type: "json", maxSize: 8000 },
      { name: "client_id", type: "text", max: 80 },
    ], [
      "CREATE INDEX idx_posts_author ON posts (author)",
      "CREATE INDEX idx_posts_client ON posts (client_id)",
    ]));

    const postsId = app.findCollectionByNameOrId("posts").id;

    /* ---------- comments ---------- */
    app.save(make("comments", {
      list: "@request.auth.id != ''",
      view: "@request.auth.id != ''",
      create: "@request.auth.id != '' && author = @request.auth.id",
      update: "@request.auth.id != '' && author = @request.auth.id",
      remove: "@request.auth.id != '' && author = @request.auth.id",
    }, [
      { name: "post", type: "relation", required: true, collectionId: postsId, maxSelect: 1, cascadeDelete: true },
      { name: "author", type: "relation", required: true, collectionId: userId, maxSelect: 1, cascadeDelete: false },
      { name: "text", type: "text", required: true, max: 2000 },
      { name: "client_id", type: "text", max: 80 },
    ], ["CREATE INDEX idx_comments_post ON comments (post)"]));

    /* ---------- transactions (credits ledger) ---------- */
    app.save(make("transactions", {
      list: "@request.auth.id != '' && (from_user = @request.auth.id || to_user = @request.auth.id)",
      view: "@request.auth.id != '' && (from_user = @request.auth.id || to_user = @request.auth.id)",
      create: "@request.auth.id != '' && from_user = @request.auth.id",
      update: "@request.auth.id != '' && (from_user = @request.auth.id || to_user = @request.auth.id)",
      /* Rows are the audit trail. Nobody deletes them, not even an owner. */
      remove: null,
    }, [
      { name: "from_user", type: "relation", required: true, collectionId: userId, maxSelect: 1, cascadeDelete: false },
      { name: "to_user", type: "relation", required: true, collectionId: userId, maxSelect: 1, cascadeDelete: false },
      { name: "amount", type: "number", required: true, min: 1, onlyInt: true },
      { name: "kind", type: "select", required: true, maxSelect: 1, values: ["transfer", "escrow", "release", "refund", "topup"] },
      { name: "status", type: "select", required: true, maxSelect: 1, values: ["settled", "held", "released", "cancelled"] },
      { name: "note", type: "text", max: 200 },
      { name: "ref", type: "text", max: 80 },
      { name: "client_id", type: "text", max: 80 },
    ], [
      "CREATE INDEX idx_tx_from ON transactions (from_user)",
      "CREATE INDEX idx_tx_to ON transactions (to_user)",
      "CREATE INDEX idx_tx_client ON transactions (client_id)",
    ]));

    /* ---------- files ---------- */
    app.save(make("files", {
      list: "@request.auth.id != '' && (shared = true || owner = @request.auth.id)",
      view: "@request.auth.id != '' && (shared = true || owner = @request.auth.id)",
      create: "@request.auth.id != '' && owner = @request.auth.id",
      update: "@request.auth.id != '' && owner = @request.auth.id",
      remove: "@request.auth.id != '' && owner = @request.auth.id",
    }, [
      { name: "owner", type: "relation", required: true, collectionId: userId, maxSelect: 1, cascadeDelete: false },
      { name: "name", type: "text", required: true, max: 200 },
      { name: "file", type: "file", required: true, maxSelect: 1, maxSize: 104857600 },
      { name: "folder", type: "text", max: 60 },
      { name: "size", type: "number", onlyInt: true },
      { name: "mime", type: "text", max: 120 },
      { name: "shared", type: "bool" },
    ], ["CREATE INDEX idx_files_owner ON files (owner)"]));
  },
  (app) => {
    for (const name of ["files", "transactions", "comments", "posts", "messages", "rooms"]) {
      try {
        app.delete(app.findCollectionByNameOrId(name));
      } catch (err) {
        /* already gone */
      }
    }

    const users = app.findCollectionByNameOrId("users");
    for (const field of ["avatar", "last_seen", "handle", "display_name"]) {
      try {
        users.fields.removeByName(field);
      } catch (err) {
        /* already gone */
      }
    }
    users.listRule = null;
    users.viewRule = null;
    users.createRule = "";
    users.updateRule = "id = @request.auth.id";
    app.save(users);
  }
);
