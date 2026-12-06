package bench;

import bench.Library.AddBookInput;
import bench.Library.Author;
import bench.Library.Book;
import java.util.ArrayList;
import java.util.List;
import org.springframework.graphql.data.method.annotation.Argument;
import org.springframework.graphql.data.method.annotation.BatchMapping;
import org.springframework.graphql.data.method.annotation.MutationMapping;
import org.springframework.graphql.data.method.annotation.QueryMapping;
import org.springframework.graphql.data.method.annotation.SchemaMapping;
import org.springframework.stereotype.Controller;

@Controller
public class LibraryController {
    private final Library library;

    public LibraryController(Library library) {
        this.library = library;
    }

    @QueryMapping
    public String hello() {
        return "world";
    }

    @QueryMapping
    public Book book(@Argument String id) {
        return library.bookById(id);
    }

    @QueryMapping
    public List<Book> books(@Argument int first) {
        return library.books(first);
    }

    @QueryMapping
    public List<Author> authors(@Argument int first) {
        return library.authors(first);
    }

    @MutationMapping
    public Book addBook(@Argument AddBookInput input) {
        return new Book(
                String.valueOf(Library.BOOK_COUNT + 1),
                input.title(),
                input.year(),
                input.pages(),
                input.rating(),
                input.genre(),
                Integer.parseInt(input.authorId()));
    }

    /** Book.author, batched: Spring GraphQL registers a DataLoader for this method. */
    @BatchMapping
    public List<Author> author(List<Book> books) {
        List<Author> authors = new ArrayList<>(books.size());
        for (Book book : books) {
            authors.add(library.author(book.authorId()));
        }
        return authors;
    }

    @SchemaMapping
    public List<Book> books(Author author) {
        return library.booksOf(author);
    }
}
