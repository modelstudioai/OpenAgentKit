plugins {
    id("com.android.library")
    kotlin("android")
    id("maven-publish")
}

android {
    namespace = "dev.openagentkit.collaboration"
    compileSdk = 36
    defaultConfig { minSdk = 26 }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    publishing { singleVariant("release") { withSourcesJar() } }
}
kotlin { jvmToolchain(17) }

dependencies {
    api("org.jetbrains.kotlinx:kotlinx-coroutines-core:1.9.0")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
}

publishing {
    repositories { maven { url = uri(layout.buildDirectory.dir("maven-repository")) } }
}
afterEvaluate {
    publishing.publications.create<MavenPublication>("release") {
        from(components["release"])
        groupId = "dev.openagentkit"
        artifactId = "collaboration-sdk-android"
        version = "0.1.0"
    }
}
tasks.register<Zip>("packageMavenRepository") {
    dependsOn("publishReleasePublicationToMavenRepository")
    from(layout.buildDirectory.dir("maven-repository"))
    archiveFileName.set("collaboration-sdk-android-0.1.0-maven.zip")
    destinationDirectory.set(layout.buildDirectory.dir("distributions"))
}
