use std::{collections::HashMap, sync::Arc};

use async_graphql::{
    dataloader::{DataLoader, HashMapCache, Loader},
    ComplexObject, Context, EmptySubscription, Enum, InputObject, Object, Result, Schema,
    SimpleObject, ID,
};
use async_graphql_axum::{GraphQLRequest, GraphQLResponse};
use axum::{extract::State, routing::post, Router};

const AUTHOR_COUNT: usize = 100;
const BOOK_COUNT: usize = 1000;
const GENRES: [Genre; 5] = [
    Genre::Fiction,
    Genre::Mystery,
    Genre::Science,
    Genre::History,
    Genre::Fantasy,
];

#[derive(Enum, Clone, Copy, PartialEq, Eq)]
enum Genre {
    Fiction,
    Mystery,
    Science,
    History,
    Fantasy,
}

#[derive(SimpleObject, Clone)]
#[graphql(complex)]
struct Book {
    id: ID,
    title: String,
    year: i32,
    pages: i32,
    rating: f64,
    genre: Genre,
    #[graphql(skip)]
    author_id: usize,
}

type AuthorDataLoader = DataLoader<AuthorLoader, HashMapCache>;

#[ComplexObject]
impl Book {
    async fn author(&self, ctx: &Context<'_>) -> Result<Author> {
        let loader = ctx.data_unchecked::<AuthorDataLoader>();
        Ok(loader.load_one(self.author_id).await?.expect("author exists"))
    }
}

#[derive(SimpleObject, Clone)]
#[graphql(complex)]
struct Author {
    id: ID,
    name: String,
    #[graphql(skip)]
    number: usize,
}

#[ComplexObject]
impl Author {
    async fn books<'a>(&self, ctx: &Context<'a>) -> Vec<&'a Book> {
        let data = ctx.data_unchecked::<Arc<Data>>();
        data.books_by_author[self.number - 1]
            .iter()
            .map(|&index| &data.books[index])
            .collect()
    }
}

#[derive(InputObject)]
struct AddBookInput {
    title: String,
    year: i32,
    pages: i32,
    rating: f64,
    genre: Genre,
    author_id: ID,
}

/// The dataset from docs/SPEC.md, built once at startup.
struct Data {
    books: Vec<Book>,
    authors: Vec<Author>,
    books_by_author: Vec<Vec<usize>>,
}

impl Data {
    fn new() -> Self {
        let books: Vec<Book> = (1..=BOOK_COUNT)
            .map(|n| Book {
                id: ID(n.to_string()),
                title: format!("Book {n}"),
                year: 1900 + (n % 125) as i32,
                pages: 100 + ((n * 7) % 900) as i32,
                rating: (n % 50) as f64 / 10.0,
                genre: GENRES[n % GENRES.len()],
                author_id: (n - 1) % AUTHOR_COUNT + 1,
            })
            .collect();
        let authors = (1..=AUTHOR_COUNT)
            .map(|n| Author {
                id: ID(n.to_string()),
                name: format!("Author {n}"),
                number: n,
            })
            .collect();
        let mut books_by_author = vec![Vec::new(); AUTHOR_COUNT];
        for (index, book) in books.iter().enumerate() {
            books_by_author[book.author_id - 1].push(index);
        }
        Self {
            books,
            authors,
            books_by_author,
        }
    }
}

struct AuthorLoader(Arc<Data>);

impl Loader<usize> for AuthorLoader {
    type Value = Author;
    type Error = Arc<std::convert::Infallible>;

    async fn load(&self, keys: &[usize]) -> Result<HashMap<usize, Author>, Self::Error> {
        Ok(keys
            .iter()
            .map(|&id| (id, self.0.authors[id - 1].clone()))
            .collect())
    }
}

struct Query;

#[Object]
impl Query {
    async fn hello(&self) -> &'static str {
        "world"
    }

    async fn book<'a>(&self, ctx: &Context<'a>, id: ID) -> Option<&'a Book> {
        let data = ctx.data_unchecked::<Arc<Data>>();
        let n: usize = id.parse().ok()?;
        data.books.get(n.checked_sub(1)?)
    }

    async fn books<'a>(&self, ctx: &Context<'a>, first: i32) -> &'a [Book] {
        let data = ctx.data_unchecked::<Arc<Data>>();
        &data.books[..(first.max(0) as usize).min(data.books.len())]
    }

    async fn authors<'a>(&self, ctx: &Context<'a>, first: i32) -> &'a [Author] {
        let data = ctx.data_unchecked::<Arc<Data>>();
        &data.authors[..(first.max(0) as usize).min(data.authors.len())]
    }
}

struct Mutation;

#[Object]
impl Mutation {
    async fn add_book(&self, input: AddBookInput) -> Result<Book> {
        Ok(Book {
            id: ID((BOOK_COUNT + 1).to_string()),
            title: input.title,
            year: input.year,
            pages: input.pages,
            rating: input.rating,
            genre: input.genre,
            author_id: input.author_id.parse()?,
        })
    }
}

type AppSchema = Schema<Query, Mutation, EmptySubscription>;

#[derive(Clone)]
struct AppState {
    schema: AppSchema,
    data: Arc<Data>,
}

async fn graphql(State(state): State<AppState>, req: GraphQLRequest) -> GraphQLResponse {
    let loader = DataLoader::with_cache(
        AuthorLoader(Arc::clone(&state.data)),
        tokio::spawn,
        HashMapCache::default(),
    );
    state.schema.execute(req.into_inner().data(loader)).await.into()
}

#[tokio::main]
async fn main() {
    let data = Arc::new(Data::new());
    let schema = Schema::build(Query, Mutation, EmptySubscription)
        .data(Arc::clone(&data))
        .finish();

    let app = Router::new()
        .route("/graphql", post(graphql))
        .with_state(AppState { schema, data });
    let port = std::env::var("PORT").unwrap_or_else(|_| "8000".into());
    let listener = tokio::net::TcpListener::bind(format!("0.0.0.0:{port}"))
        .await
        .unwrap();
    axum::serve(listener, app).await.unwrap();
}
