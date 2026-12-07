FROM container-registry.oracle.com/graalvm/native-image:25 AS build
COPY --from=maven:3.9-eclipse-temurin-25 /usr/share/maven /opt/maven
WORKDIR /app
COPY pom.xml ./
COPY src ./src
RUN /opt/maven/bin/mvn -q -B package

# The binary links glibc dynamically; this image's is newer than the build image's.
FROM debian:trixie-slim
COPY --from=build /app/target/server /server
USER nobody
CMD ["/server"]
