import enum
import os

import strawberry
import uvicorn
from strawberry.asgi import GraphQL
from strawberry.dataloader import DataLoader
from strawberry.extensions import ParserCache, ValidationCache

AUTHOR_COUNT = 100
BOOK_COUNT = 1000


@strawberry.enum
class Genre(enum.Enum):
    FICTION = "FICTION"
    MYSTERY = "MYSTERY"
    SCIENCE = "SCIENCE"
    HISTORY = "HISTORY"
    FANTASY = "FANTASY"


GENRES = list(Genre)


@strawberry.type
class Author:
    id: strawberry.ID
    name: str
    number: strawberry.Private[int]

    @strawberry.field
    def books(self) -> list["Book"]:
        return BOOKS_BY_AUTHOR[self.number - 1]


@strawberry.type
class Book:
    id: strawberry.ID
    title: str
    year: int
    pages: int
    rating: float
    genre: Genre
    author_id: strawberry.Private[int]

    @strawberry.field
    async def author(self, info: strawberry.Info) -> Author:
        return await info.context["author_loader"].load(self.author_id)


@strawberry.input
class AddBookInput:
    title: str
    year: int
    pages: int
    rating: float
    genre: Genre
    author_id: strawberry.ID


# The dataset from docs/SPEC.md, built once at startup.
BOOKS = [
    Book(
        id=strawberry.ID(str(n)),
        title=f"Book {n}",
        year=1900 + n % 125,
        pages=100 + (n * 7) % 900,
        rating=(n % 50) / 10,
        genre=GENRES[n % len(GENRES)],
        author_id=(n - 1) % AUTHOR_COUNT + 1,
    )
    for n in range(1, BOOK_COUNT + 1)
]
AUTHORS = [Author(id=strawberry.ID(str(n)), name=f"Author {n}", number=n) for n in range(1, AUTHOR_COUNT + 1)]
BOOKS_BY_AUTHOR = [[book for book in BOOKS if book.author_id == n] for n in range(1, AUTHOR_COUNT + 1)]


async def load_authors(ids: list[int]) -> list[Author]:
    return [AUTHORS[id - 1] for id in ids]


@strawberry.type
class Query:
    @strawberry.field
    def hello(self) -> str:
        return "world"

    @strawberry.field
    def book(self, id: strawberry.ID) -> Book | None:
        if not id.isascii() or not id.isdigit():
            return None
        n = int(id)
        return BOOKS[n - 1] if 1 <= n <= BOOK_COUNT else None

    @strawberry.field
    def books(self, first: int) -> list[Book]:
        return BOOKS[: max(first, 0)]

    @strawberry.field
    def authors(self, first: int) -> list[Author]:
        return AUTHORS[: max(first, 0)]


@strawberry.type
class Mutation:
    @strawberry.mutation
    def add_book(self, input: AddBookInput) -> Book:
        return Book(
            id=strawberry.ID(str(BOOK_COUNT + 1)),
            title=input.title,
            year=input.year,
            pages=input.pages,
            rating=input.rating,
            genre=input.genre,
            author_id=int(input.author_id),
        )


class App(GraphQL):
    async def get_context(self, request, response=None):
        # One loader per request.
        return {"request": request, "response": response, "author_loader": DataLoader(load_fn=load_authors)}


app = App(
    strawberry.Schema(query=Query, mutation=Mutation, extensions=[ParserCache, ValidationCache]),
    graphql_ide=None,
)

if __name__ == "__main__":
    uvicorn.run(app, host="0.0.0.0", port=int(os.environ.get("PORT", "8000")), log_level="warning", access_log=False)
