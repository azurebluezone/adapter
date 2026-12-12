<?php

namespace App\Http\Controllers;

use App\Models\Post;

class PostController extends Controller
{
    public function index(): array
    {
        return Post::query()->get()->all();
    }

    public function store(): Post
    {
        return new Post();
    }
}
