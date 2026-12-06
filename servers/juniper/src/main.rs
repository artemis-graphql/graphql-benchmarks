use std::{collections::HashMap, sync::Arc};

use axum::{
    extract::State,
    http::{header::CONTENT_TYPE, StatusCode},
    response::IntoResponse,
    routing::post,
    Json, Router,
};
use dataloader::{non_cached::Loader, BatchFn};
use juniper::{
    graphql_object, http::GraphQLRequest, EmptySubscription, FieldResult, GraphQLEnum,
    GraphQLInputObject, RootNode, ID,
};

const AUTHOR_COUNT: usize = 100;
const BOOK_COUNT: usize = 1000;
const GENRES: [Genre; 5] = [
    Genre::Fiction,
    Genre::Mystery,
    Genre::Science,
    Genre::History,
    Genre::Fantasy,
];

#[derive(GraphQLEnum, Clone, Copy)]
enum Genre {
    Fiction,
    Mystery,
    Science,
    History,
    Fantasy,
}

#[derive(Clone)]
struct Book {
    id: ID,
    title: String,
    year: i32,
    pages: i32,
    rating: f64,
    genre: Genre,
    author_id: usize,
}

#[graphql_object(context = Context)]
impl Book {
    fn id(&self) -> &ID {
        &self.id
    }

    fn title(&self) -> &str {
        &self.title
    }

    fn year(&self) -> i32 {
        self.year
    }

    fn pages(&self) -> i32 {
        self.pages
    }

    fn rating(&self) -> f64 {
        self.rating
    }

    fn genre(&self) -> Genre {
        self.genre
    }

    async fn author(&self, context: &Context) -> Author {
        context.author_loader.load(self.author_id).await
    }
}

#[derive(Clone)]
struct Author {
    id: ID,
    name: String,
    number: usize,
}

#[graphql_object(context = Context)]
impl Author {
    fn id(&self) -> &ID {
        &self.id
    }

    fn name(&self) -> &str {
        &self.name
    }

    fn books<'a>(&self, context: &'a Context) -> Vec<&'a Book> {
        let data = &context.data;
        data.books_by_author[self.number - 1]
            .iter()
            .map(|&index| &data.books[index])
            .collect()
    }
}

#[derive(GraphQLInputObject)]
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
                id: ID::from(n.to_string()),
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
                id: ID::from(n.to_string()),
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

struct AuthorBatcher(Arc<Data>);

impl BatchFn<usize, Author> for AuthorBatcher {
    async fn load(&mut self, keys: &[usize]) -> HashMap<usize, Author> {
        keys.iter()
            .map(|&id| (id, self.0.authors[id - 1].clone()))
            .collect()
    }
}

/// Created for every request, so each request gets its own loader.
struct Context {
    data: Arc<Data>,
    author_loader: Loader<usize, Author, AuthorBatcher>,
}

impl Context {
    fn new(data: Arc<Data>) -> Self {
        Self {
            author_loader: Loader::new(AuthorBatcher(data.clone())),
            data,
        }
    }
}

impl juniper::Context for Context {}

struct Query;

#[graphql_object(context = Context)]
impl Query {
    fn hello() -> &'static str {
        "world"
    }

    fn book<'a>(context: &'a Context, id: ID) -> Option<&'a Book> {
        let n: usize = id.parse().ok()?;
        context.data.books.get(n.checked_sub(1)?)
    }

    fn books<'a>(context: &'a Context, first: i32) -> &'a [Book] {
        let books = &context.data.books;
        &books[..(first.max(0) as usize).min(books.len())]
    }

    fn authors<'a>(context: &'a Context, first: i32) -> &'a [Author] {
        let authors = &context.data.authors;
        &authors[..(first.max(0) as usize).min(authors.len())]
    }
}

struct Mutation;

#[graphql_object(context = Context)]
impl Mutation {
    fn add_book(input: AddBookInput) -> FieldResult<Book> {
        Ok(Book {
            id: ID::from((BOOK_COUNT + 1).to_string()),
            title: input.title,
            year: input.year,
            pages: input.pages,
            rating: input.rating,
            genre: input.genre,
            author_id: input.author_id.parse()?,
        })
    }
}

type Schema = RootNode<Query, Mutation, EmptySubscription<Context>>;

#[derive(Clone)]
struct AppState {
    schema: Arc<Schema>,
    data: Arc<Data>,
}

async fn graphql(State(state): State<AppState>, Json(request): Json<GraphQLRequest>) -> impl IntoResponse {
    let context = Context::new(state.data.clone());
    let response = request.execute(&state.schema, &context).await;
    let status = if response.is_ok() {
        StatusCode::OK
    } else {
        StatusCode::BAD_REQUEST
    };
    let body = serde_json::to_vec(&response).expect("response serializes");
    (status, [(CONTENT_TYPE, "application/json")], body)
}

#[tokio::main]
async fn main() {
    let state = AppState {
        schema: Arc::new(Schema::new(Query, Mutation, EmptySubscription::new())),
        data: Arc::new(Data::new()),
    };
    let app = Router::new()
        .route("/graphql", post(graphql))
        .with_state(state);
    let port = std::env::var("PORT").unwrap_or_else(|_| "8000".into());
    let listener = tokio::net::TcpListener::bind(format!("0.0.0.0:{port}"))
        .await
        .unwrap();
    axum::serve(listener, app).await.unwrap();
}
