use std::{collections::HashMap, convert::Infallible, future::Future, sync::Arc};

use artemis_axum::GraphQL;
use artemis_dataloader::BatchLoader;
use artemis_server::{Error, OrderedMap, Server, Value};

const SCHEMA: &str = include_str!("../schema.graphql");
const AUTHOR_COUNT: usize = 100;
const BOOK_COUNT: usize = 1000;
const GENRES: [&str; 5] = ["FICTION", "MYSTERY", "SCIENCE", "HISTORY", "FANTASY"];

/// The dataset from docs/SPEC.md, built once at startup as the values the
/// resolvers return. `authorId` and `number` are not in the schema; the
/// `Book.author` and `Author.books` resolvers read them from their parent.
struct Data {
    books: Vec<Value>,
    authors: Vec<Value>,
    books_by_author: Vec<Vec<Value>>,
}

fn book(id: usize, title: &str, year: i64, pages: i64, rating: f64, genre: &str, author: usize) -> Value {
    Value::object([
        ("id", Value::from(id.to_string())),
        ("title", Value::from(title)),
        ("year", Value::Int(year)),
        ("pages", Value::Int(pages)),
        ("rating", Value::Float(rating)),
        ("genre", Value::Enum(genre.to_owned())),
        ("authorId", Value::Int(author as i64)),
    ])
}

impl Data {
    fn new() -> Self {
        let authors = (1..=AUTHOR_COUNT)
            .map(|n| {
                Value::object([
                    ("id", Value::from(n.to_string())),
                    ("name", Value::from(format!("Author {n}"))),
                    ("number", Value::Int(n as i64)),
                ])
            })
            .collect();
        let mut books = Vec::with_capacity(BOOK_COUNT);
        let mut books_by_author = vec![Vec::new(); AUTHOR_COUNT];
        for n in 1..=BOOK_COUNT {
            let author = (n - 1) % AUTHOR_COUNT + 1;
            let value = book(
                n,
                &format!("Book {n}"),
                1900 + (n % 125) as i64,
                100 + ((n * 7) % 900) as i64,
                (n % 50) as f64 / 10.0,
                GENRES[n % GENRES.len()],
                author,
            );
            books_by_author[author - 1].push(value.clone());
            books.push(value);
        }
        Self {
            books,
            authors,
            books_by_author,
        }
    }
}

fn first(items: &[Value], count: i64) -> Vec<Value> {
    items[..(count.max(0) as usize).min(items.len())].to_vec()
}

/// Batch function behind `Book.author`. Every request gets its own loader.
#[derive(Clone)]
struct AuthorLoader(Arc<Data>);

impl BatchLoader<i64> for AuthorLoader {
    type Value = Value;
    type Error = Infallible;

    fn load(&self, ids: &[i64]) -> impl Future<Output = Result<HashMap<i64, Value>, Infallible>> + Send {
        let found = ids
            .iter()
            .map(|&id| (id, self.0.authors[id as usize - 1].clone()))
            .collect();
        std::future::ready(Ok(found))
    }
}

fn server(data: Arc<Data>) -> Server {
    Server::builder()
        .sdl_named("schema.graphql", SCHEMA)
        .batch_loader(AuthorLoader(Arc::clone(&data)))
        .app_data_arc(data)
        .query("hello", |_| Ok("world"))
        .query("book", |ctx| {
            let id: String = ctx.arg("id")?;
            let data = ctx.try_data::<Data>()?;
            Ok(id
                .parse::<usize>()
                .ok()
                .and_then(|n| data.books.get(n.checked_sub(1)?))
                .cloned())
        })
        .query("books", |ctx| {
            Ok(first(&ctx.try_data::<Data>()?.books, ctx.arg("first")?))
        })
        .query("authors", |ctx| {
            Ok(first(&ctx.try_data::<Data>()?.authors, ctx.arg("first")?))
        })
        .mutation("addBook", |ctx| {
            let input: OrderedMap<String, Value> = ctx.arg("input")?;
            let field = |name: &str| input.get(name).cloned().unwrap_or(Value::Null);
            let author: i64 = field("authorId")
                .as_str()
                .and_then(|id| id.parse().ok())
                .ok_or_else(|| Error::new("authorId is not a number"))?;
            Ok(Value::object([
                ("id", Value::from((BOOK_COUNT + 1).to_string())),
                ("title", field("title")),
                ("year", field("year")),
                ("pages", field("pages")),
                ("rating", field("rating")),
                ("genre", field("genre")),
                ("authorId", Value::Int(author)),
            ]))
        })
        .resolver_async("Book", "author", |ctx| {
            let loader = ctx.loader::<i64, AuthorLoader>();
            let id = ctx.parent_as::<i64>("authorId");
            async move { Ok(loader?.load(id?).await?.unwrap_or(Value::Null)) }
        })
        .resolver("Author", "books", |ctx| {
            let number: usize = ctx.parent_as("number")?;
            Ok(ctx.try_data::<Data>()?.books_by_author[number - 1].clone())
        })
        .build()
        .expect("every registration matches the schema")
}

#[tokio::main]
async fn main() -> std::io::Result<()> {
    let app = axum::Router::new().route_service("/graphql", GraphQL::new(server(Arc::new(Data::new()))));
    let port = std::env::var("PORT").unwrap_or_else(|_| "8000".into());
    let listener = tokio::net::TcpListener::bind(format!("0.0.0.0:{port}")).await?;
    axum::serve(listener, app).await
}
